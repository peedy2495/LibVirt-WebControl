import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("development_user", Path(__file__).parents[1] / "deploy/cloud-init/webview-development-user.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DevelopmentUserTests(TestCase):
    def test_missing_disabled_or_similar_flag_never_touches_accounts(self):
        for cmdline in ("", "webview-user=0", "other-webview-user=1", "cloud-config-url=http://pxe/webview-user=1", "webview-user=1 webview-user=0"):
            with patch.object(module.pwd, "getpwnam") as lookup, patch.object(module.subprocess, "run") as command, patch.object(module, "atomic_write") as write:
                self.assertFalse(module.configure(cmdline))
                lookup.assert_not_called()
                command.assert_not_called()
                write.assert_not_called()

    def test_only_explicit_opt_in_enables(self):
        self.assertTrue(module.enabled("ip=dhcp webview-user=1 autoinstall"))
        self.assertTrue(module.enabled("webview-user=0 webview-user=1"))
        with self.assertRaises(ValueError): module.enabled("webview-user=true")

    def test_ini_edit_preserves_other_sections_comments_and_settings(self):
        original = "# header\n[daemon]\n# keep comment\nWaylandEnable=false\nAutomaticLogin=old\nAutomaticLogin=duplicate\n[xdmcp]\nEnable=false\n"
        updated = module.set_ini_values(original, "daemon", {"AutomaticLogin": "webview", "AutomaticLoginEnable": "true"})
        self.assertIn("# keep comment\nWaylandEnable=false", updated)
        self.assertIn("[xdmcp]\nEnable=false", updated)
        self.assertEqual(updated.count("AutomaticLogin="), 1)
        self.assertEqual(module.set_ini_values(updated, "daemon", {"AutomaticLogin": "webview", "AutomaticLoginEnable": "true"}), updated)

    def test_uid_collision_fails_before_any_command_or_write(self):
        with patch.object(module.os, "geteuid", return_value=0), patch.object(module.Path, "is_file", return_value=True), patch.object(module.pwd, "getpwuid", return_value=SimpleNamespace(pw_name="other")), patch.object(module.subprocess, "run") as command, patch.object(module, "atomic_write") as write:
            with self.assertRaises(RuntimeError): module.configure("webview-user=1")
            command.assert_not_called()
            write.assert_not_called()

    def test_enabled_profile_creates_locked_unprivileged_user_and_autologin(self):
        with patch.object(module.os, "geteuid", return_value=0), patch.object(module.Path, "is_file", return_value=True), patch.object(module.Path, "exists", return_value=False), patch.object(module.Path, "read_text", return_value="[daemon]\nWaylandEnable=false\n"), patch.object(module.pwd, "getpwuid", side_effect=KeyError), patch.object(module.pwd, "getpwnam", side_effect=KeyError), patch.object(module.grp, "getgrnam", side_effect=KeyError), patch.object(module.subprocess, "run") as command, patch.object(module, "atomic_write") as write:
            self.assertTrue(module.configure("webview-user=1"))
            arguments = command.call_args_list[0].args[0]
            self.assertEqual(arguments[arguments.index("--uid") + 1], "990")
            self.assertEqual(arguments[arguments.index("--password") + 1], "!")
            self.assertNotIn("--groups", arguments)
            self.assertIn("SystemAccount=false", write.call_args_list[0].args[1])
            self.assertIn("AutomaticLogin=webview", write.call_args_list[1].args[1])


if __name__ == "__main__": main()
