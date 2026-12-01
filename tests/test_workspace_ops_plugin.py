"""Integrity and hygiene checks for the bundled Workspace Ops Radar Orca plugin.

Runs in the standard Python unittest suite (macOS CI Python 3.9 & 3.x) with no third-party
dependencies; when Node.js is available, also checks the syntax of every panel module.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parent.parent
PLUGIN_DIR = REPO_ROOT / "plugins" / "workspace-ops"
PANEL_DIR = PLUGIN_DIR / "panel"
IMPORT_RE = re.compile(r"""(?:^|\n)\s*(?:import|export)\b[^'"]*?\bfrom\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]""")


def panel_modules() -> list:
    return sorted(PANEL_DIR.rglob("*.js"))


class WorkspaceOpsPluginTests(unittest.TestCase):
    def test_manifest_valid_and_entries_exist(self) -> None:
        manifest_path = PLUGIN_DIR / "orca-plugin.json"
        self.assertTrue(manifest_path.is_file(), "orca-plugin.json missing")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

        self.assertEqual(manifest["manifestVersion"], 2)
        self.assertEqual(manifest["execution"], "trusted-worker")
        self.assertEqual(manifest["pluginApi"], 1)
        self.assertEqual(manifest["id"], "workspace-ops-radar")
        self.assertTrue((PLUGIN_DIR / manifest["main"]).is_file(), "worker main file missing")

        panels = manifest.get("contributes", {}).get("panels", [])
        self.assertGreaterEqual(len(panels), 1)
        for panel in panels:
            self.assertTrue((PLUGIN_DIR / panel["entry"]).is_file(), f"panel entry missing: {panel['entry']}")

        capabilities = {c["kind"] for c in manifest.get("capabilities", [])}
        for required in ("workspace:read", "workspace:write", "agent:read", "storage:own", "settings:own"):
            self.assertIn(required, capabilities)

    def test_panel_html_has_no_external_network_assets(self) -> None:
        html_path = PLUGIN_DIR / "panel" / "index.html"
        html = html_path.read_text(encoding="utf-8")
        self.assertIn('./styles.css', html)
        self.assertIn('./app.js', html)
        self.assertTrue((PLUGIN_DIR / "panel" / "styles.css").is_file())
        self.assertTrue((PLUGIN_DIR / "panel" / "app.js").is_file())
        self.assertIsNone(
            re.search(r'(?:src|href)\s*=\s*["\']https?://', html, re.IGNORECASE),
            "Orca plugin HTML frames block external network requests",
        )

    def test_no_hardcoded_user_home_paths_in_runtime_sources(self) -> None:
        runtime = [PLUGIN_DIR / "src" / name for name in ("core.ts", "collectors.ts", "worker.ts", "protocol.ts")]
        for path in runtime + panel_modules():
            text = path.read_text(encoding="utf-8")
            self.assertIsNone(
                re.search(r"/Users/[A-Za-z0-9_.-]+/", text),
                f"Hardcoded /Users/<name>/ path found in {path.relative_to(PLUGIN_DIR)}",
            )

    def test_panel_modules_import_only_existing_relative_files(self) -> None:
        # Orca frames load ES modules from the plugin folder only: a bare package or a typo in a
        # relative path leaves the panel blank, so every import must resolve to a real file.
        modules = panel_modules()
        self.assertIn(PANEL_DIR / "app.js", modules)
        for path in modules:
            text = path.read_text(encoding="utf-8")
            for match in IMPORT_RE.finditer(text):
                spec = match.group(1) or match.group(2)
                rel = path.relative_to(PLUGIN_DIR)
                self.assertTrue(spec.startswith("./") or spec.startswith("../"), f"{rel} imports bare module {spec!r}")
                self.assertTrue(spec.endswith(".js"), f"{rel} must import {spec!r} with its .js extension")
                target = (path.parent / spec).resolve()
                self.assertTrue(target.is_file(), f"{rel} imports missing file {spec!r}")
                self.assertTrue(PANEL_DIR.resolve() in target.parents, f"{rel} imports {spec!r} outside panel/")

    def test_concurrent_archives_and_invalid_git_status(self) -> None:
        node = shutil.which("node")
        if not node or subprocess.run([node, "-p", "Boolean(process.features.typescript)"],
                                      capture_output=True, text=True).stdout.strip() != "true":
            return
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            wt = root / "AI/Orca/Worktrees/demo"
            wt.mkdir(parents=True)
            subprocess.run(["git", "init", "-qb", "fix.v2", str(wt)], check=True)
            subprocess.run(["git", "-C", str(wt), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                            "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "fixture"], check=True)
            (wt / "draft.txt").write_text("uncommitted")
            script = """
                import {createNodeCollector} from './src/collectors.ts'
                const [workspaceRoot, worktree, count] = process.argv.slice(1)
                const env = {workspaceRoot, homeDir: workspaceRoot, childEnv: process.env}
                const collector = createNodeCollector()
                const jobs = Array.from({length: Number(count)}, () => collector.archiveWorktree(env, worktree))
                console.log(JSON.stringify(await Promise.all(jobs)))
            """

            def archive(count):
                result = subprocess.run([node, "--input-type=module", "-e", script, str(root), str(wt), str(count)],
                                        cwd=PLUGIN_DIR, capture_output=True, text=True, timeout=30, check=True)
                return json.loads(result.stdout)

            copies = archive(3)
            self.assertEqual(len({item["archiveDir"] for item in copies}), 3)
            for item in copies:
                self.assertTrue(item["ok"], item)
                dest = Path(item["archiveDir"])
                receipt = json.loads((dest / "archive-receipt.json").read_text())
                self.assertEqual(receipt["branch"], "fix.v2")
                subprocess.run(["shasum", "-a", "256", "-c", "SHA256SUMS.txt"], cwd=dest,
                               check=True, capture_output=True)
                listing = subprocess.check_output(["tar", "-tzf", str(dest / "worktree-snapshot.tar.gz")], text=True)
                self.assertIn("demo/draft.txt", listing.splitlines())

            (wt / ".git/index").write_bytes(b"invalid index")
            failed, = archive(1)
            self.assertFalse(failed["ok"])
            self.assertIn("git status", failed["message"])

    def test_panel_js_syntax_when_node_available(self) -> None:
        node = shutil.which("node")
        if not node:
            return
        # Checked as .mjs so every Node version parses them as ES modules.
        with tempfile.TemporaryDirectory() as tmp:
            for path in panel_modules():
                copy = Path(tmp) / (path.relative_to(PANEL_DIR).as_posix().replace("/", "__") + ".mjs")
                copy.write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
                res = subprocess.run(
                    [node, "--check", str(copy)],
                    capture_output=True,
                    text=True,
                    timeout=15,
                    check=False,
                )
                self.assertEqual(res.returncode, 0, f"{path.relative_to(PLUGIN_DIR)}: {res.stderr}")


if __name__ == "__main__":
    unittest.main()
