import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest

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


if __name__ == "__main__": unittest.main()
