import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import unittest
import os
import tempfile

spec = importlib.util.spec_from_file_location("guest_agent", Path(__file__).parents[1] / "guest/agent.py")
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)


class Node:
    def __init__(self, name, children=()):
        self.name, self.children = name, list(children)
        self.path = "/object/" + name
        self.app = SimpleNamespace(bus_name=":1.42")
        self.read = []

    def get_process_id(self): return 42
    def get_child_count(self): return len(self.children)
    def get_child_at_index(self, index):
        self.read.append(index)
        return self.children[index]
    def get_role_name(self): return "panel"
    def get_name(self): return self.name
    def get_state_set(self): return SimpleNamespace(get_states=lambda: [])
    def get_component_iface(self): return None
    def get_editable_text_iface(self): return None
    def get_action_iface(self): return None


class GuestTests(unittest.TestCase):
    def setUp(self):
        self.tree = Node("root", [Node("other"), Node("target", [Node(f"child{i}") for i in range(6)])])

    def test_depth_zero_resolves_path_without_reading_siblings_or_descendants(self):
        result = agent.read_tree(self.tree, {"path": "/1", "depth": 0}, None)
        self.assertEqual(result["root"]["name"], "target")
        self.assertEqual(self.tree.read, [1])
        self.assertEqual(self.tree.children[1].read, [])
        self.assertNotIn("children", result["root"])

    def test_child_pagination_keeps_original_paths(self):
        result = agent.read_tree(self.tree, {"path": "/1", "depth": 1, "offset": 2, "limit": 2}, None)
        self.assertEqual([n["path"] for n in result["root"]["children"]], ["/1/2", "/1/3"])
        self.assertEqual(result["root"]["nextOffset"], 4)
        self.assertEqual(self.tree.children[1].read, [2, 3])

    def test_node_budget_does_not_fetch_the_whole_tree(self):
        result = agent.read_tree(self.tree, {"depth": 8, "maxNodes": 1}, None)
        self.assertEqual(result["nodes"], 1)
        self.assertEqual(result["root"]["truncated"], "maxNodes")
        self.assertEqual(self.tree.read, [])

    def test_invalid_paths_and_depth_are_rejected(self):
        for query in [{"path": "../1"}, {"depth": 9}, {"limit": 0}, {"depth": True}, {"path": "/100"}]:
            with self.assertRaises(agent.AgentError): agent.read_tree(self.tree, query, None)

    def test_stale_identity_prevents_invoke(self):
        with self.assertRaises(agent.AgentError) as error:
            agent.invoke(self.tree, {"path": "/1", "nodeId": "stale", "action": "click"})
        self.assertEqual(error.exception.status, 409)

    def test_identity_changes_when_path_points_at_another_object(self):
        before = agent.identity(self.tree.children[1])
        self.tree.children[1] = Node("replacement")
        with self.assertRaises(agent.AgentError):
            agent.read_tree(self.tree, {"path": "/1", "nodeId": before}, None)

    def test_invoke_calls_only_an_advertised_action_on_the_expected_object(self):
        node = self.tree.children[1]
        invoked = []
        node.get_action_iface = lambda: SimpleNamespace(
            get_n_actions=lambda: 2, get_action_name=lambda index: ["click", "expand"][index],
            do_action=lambda index: invoked.append(index) or True)
        result = agent.invoke(self.tree, {"path": "/1", "nodeId": agent.identity(node), "action": "expand"})
        self.assertTrue(result["invoked"])
        self.assertEqual(invoked, [1])
        with self.assertRaises(agent.AgentError):
            agent.invoke(self.tree, {"path": "/1", "nodeId": agent.identity(node), "action": "unknown"})
        self.assertEqual(invoked, [1])


class SessionEnvironmentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.session = {"uid": os.getuid(), "id": "c4"}

    def process(self, pid, scope, values, comm="gnome-shell"):
        p = self.root / str(pid)
        p.mkdir()
        (p / "cgroup").write_text(f"0::/user.slice/{scope}\n")
        (p / "environ").write_text("\0".join(f"{k}={v}" for k, v in values.items()))
        (p / "comm").write_text(comm + "\n")

    def test_private_greeter_bus_and_display_are_selected_without_copying_other_environment(self):
        self.process(42, "session-c4.scope", {"DBUS_SESSION_BUS_ADDRESS": "unix:abstract=/tmp/gdm-bus",
                     "DISPLAY": ":1", "XAUTHORITY": "/run/user/130/gdm/Xauthority", "LD_PRELOAD": "untrusted"})
        env = agent.session_environment(self.session, self.root)
        self.assertEqual(env["DBUS_SESSION_BUS_ADDRESS"], "unix:abstract=/tmp/gdm-bus")
        self.assertEqual(env["DISPLAY"], ":1")
        self.assertNotIn("LD_PRELOAD", env)

    def test_another_session_of_the_same_user_is_not_selected(self):
        self.process(42, "session-c40.scope", {"DBUS_SESSION_BUS_ADDRESS": "unix:abstract=/tmp/wrong"})
        env = agent.session_environment(self.session, self.root)
        self.assertEqual(env["DBUS_SESSION_BUS_ADDRESS"], f"unix:path=/run/user/{os.getuid()}/bus")

    def test_wrong_owner_and_non_unix_bus_are_ignored(self):
        self.process(42, "session-c4.scope", {"DBUS_SESSION_BUS_ADDRESS": "unix:abstract=/tmp/wrong-owner"})
        env = agent.session_environment({**self.session, "uid": os.getuid() + 1}, self.root)
        self.assertEqual(env["DBUS_SESSION_BUS_ADDRESS"], f"unix:path=/run/user/{os.getuid()+1}/bus")
        (self.root / "42/environ").write_text("DBUS_SESSION_BUS_ADDRESS=tcp:host=example.invalid")
        self.assertEqual(agent.session_environment(self.session, self.root)["DBUS_SESSION_BUS_ADDRESS"],
                         f"unix:path=/run/user/{os.getuid()}/bus")

    def test_gnome_shell_environment_has_priority_over_another_process(self):
        self.process(41, "session-c4.scope", {"DBUS_SESSION_BUS_ADDRESS": "unix:abstract=/tmp/old"}, "other")
        self.process(42, "session-c4.scope", {"DBUS_SESSION_BUS_ADDRESS": "unix:abstract=/tmp/current"})
        self.assertEqual(agent.session_environment(self.session, self.root)["DBUS_SESSION_BUS_ADDRESS"],
                         "unix:abstract=/tmp/current")


class InteractionTests(unittest.TestCase):
    def setUp(self):
        self.node = Node("field")
        self.states = ["enabled", "showing", "visible", "editable", "focusable", "focused"]
        self.node.get_state_set = lambda: SimpleNamespace(get_states=lambda: [SimpleNamespace(value_nick=s) for s in self.states])
        self.calls = []
        self.node.get_component_iface = lambda: SimpleNamespace(grab_focus=lambda: self.calls.append("focus") or True)
        self.node.get_editable_text_iface = lambda: SimpleNamespace(set_text_contents=lambda text: self.calls.append(("text", text)) or True)
        self.query = {"path": "/", "nodeId": agent.identity(self.node)}
        self.atspi = SimpleNamespace(KeySynthType=SimpleNamespace(SYM="sym", LOCKMODIFIERS="lock", UNLOCKMODIFIERS="unlock"),
                                    generate_keyboard_event=lambda *args: self.calls.append(args) or True)

    def test_text_targets_editable_object_without_returning_its_contents(self):
        result = agent.interact(self.node, "text", {**self.query, "text": "secret text"}, self.atspi)
        self.assertEqual(self.calls, [("text", "secret text")])
        self.assertTrue(result["written"])
        self.assertNotIn("secret text", str(result))

    def test_stale_or_hidden_target_cannot_be_focused_or_modified(self):
        for operation, extra in [("focus", {}), ("text", {"text": "test"}), ("keys", {"keys": ["Tab"]})]:
            with self.assertRaises(agent.AgentError):
                agent.interact(self.node, operation, {**self.query, **extra, "nodeId": "0" * 24}, self.atspi)
        self.states.remove("showing")
        with self.assertRaises(agent.AgentError):
            agent.interact(self.node, "text", {**self.query, "text": "test"}, self.atspi)
        self.assertEqual(self.calls, [])

    def test_keyboard_uses_atspi_and_releases_modifiers_on_error(self):
        def keyboard(*args):
            self.calls.append(args)
            return args[-1] != "sym"
        self.atspi.generate_keyboard_event = keyboard
        with patch.dict(os.environ, {"WEB_CONTROL_SESSION_TYPE": "x11"}):
            with self.assertRaises(agent.AgentError):
                agent.interact(self.node, "keys", {**self.query, "keys": ["Shift+Tab"]}, self.atspi)
        self.assertEqual(self.calls, ["focus", (1, None, "lock"), (agent.KEYSYMS["Tab"], None, "sym"), (1, None, "unlock")])

    def test_keyboard_rejects_unsupported_sessions_and_lost_focus(self):
        with patch.dict(os.environ, {"WEB_CONTROL_SESSION_TYPE": "wayland"}):
            with self.assertRaises(agent.AgentError):
                agent.interact(self.node, "keys", {**self.query, "keys": ["Tab"]}, self.atspi)
        self.assertEqual(self.calls, [])
        self.states.remove("focused")
        with patch.dict(os.environ, {"WEB_CONTROL_SESSION_TYPE": "x11"}):
            with self.assertRaises(agent.AgentError):
                agent.interact(self.node, "keys", {**self.query, "keys": ["Return"]}, self.atspi)
        self.assertEqual(self.calls, ["focus"])

    def test_validation_rejects_text_and_keys_before_any_input(self):
        for text in [None, "a\0b", "ä" * 513]:
            with self.assertRaises(agent.AgentError):
                agent.interact(self.node, "text", {**self.query, "text": text}, self.atspi)
        for keys in [[], ["a"], ["Tab"] * 13, ["Ctrl+Ctrl+Tab"], ["Meta+Return"], ["Return", "invalid"]]:
            with self.assertRaises(agent.AgentError):
                agent.interact(self.node, "keys", {**self.query, "keys": keys}, self.atspi)
        self.assertEqual(self.calls, [])

    def test_tree_reports_interface_operations_separately_from_native_actions(self):
        with patch.dict(os.environ, {"WEB_CONTROL_SESSION_TYPE": "x11"}):
            node = agent.read_tree(self.node, {"depth": 0}, None)["root"]
        self.assertEqual(node["operations"], ["focus", "keys", "text"])
        self.assertNotIn("actions", node)
        self.assertNotIn("text", node)
        with patch.dict(os.environ, {"WEB_CONTROL_SESSION_TYPE": "wayland"}):
            node = agent.read_tree(self.node, {"depth": 0}, None)["root"]
        self.assertEqual(node["operations"], ["focus", "text"])


if __name__ == "__main__": unittest.main()
