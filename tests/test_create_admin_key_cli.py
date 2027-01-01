import json
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "create_admin_key.mjs"


def run_node(code: str) -> dict:
    result = subprocess.run(
        ["node", "--input-type=module", "-e", code],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    if result.returncode != 0:
        raise AssertionError(f"node failed ({result.returncode}): {result.stderr}\n{result.stdout}")
    return json.loads(result.stdout)


class CreateAdminKeyCliTest(unittest.TestCase):
    def test_env_presets_overrides_and_validation(self):
        script = f"""
import {{
  parseCliArgs,
  DEFAULT_BASE_URL,
  DEFAULT_ENV_FILE,
  DEFAULT_OUT,
  PROD_BASE_URL,
  DEV_BASE_URL,
  ENV_PRESETS,
}} from {json.dumps(SCRIPT.as_uri())};
const fixedNow = new Date('2027-01-02T03:04:05.000Z');
const defaults = parseCliArgs(['--label', 'Admin prod'], fixedNow);
const dev = parseCliArgs(['--label', 'Admin dev', '--env', 'dev'], fixedNow);
const devOverride = parseCliArgs([
  '--label', 'Dev override', '--env', 'dev',
  '--base-url', 'https://dev.example.com/', '--env-file', 'custom.env', '--out', 'custom-key.env',
], fixedNow);
const prodOverride = parseCliArgs([
  '--label', 'Prod override', '--env', 'prod',
  '--base-url', 'https://prod.example.com', '--env-file', 'prod.env', '--out', 'prod-key.env',
], fixedNow);
const help = parseCliArgs(['--help'], fixedNow);
const errors = [];
for (const args of [
  ['--label', 'x', '--env', 'staging'],
  ['--label', 'x', '--env-file', '  '],
  ['--label', 'x', '--out', ''],
  ['--label', 'x', '--expires-days', '0'],
  ['--label', 'x', '--nope'],
]) {{
  try {{ parseCliArgs(args, fixedNow); errors.push(null); }}
  catch (error) {{ errors.push({{ exitCode: error.exitCode, message: error.message }}); }}
}}
console.log(JSON.stringify({{
  defaults,
  dev,
  devOverride,
  prodOverride,
  help,
  errors,
  constants: {{ DEFAULT_BASE_URL, DEFAULT_ENV_FILE, DEFAULT_OUT, PROD_BASE_URL, DEV_BASE_URL, ENV_PRESETS }},
}}));
"""
        data = run_node(script)
        self.assertEqual(data["constants"]["DEFAULT_BASE_URL"], "https://arboladoabiertobq.wsalas.com")
        self.assertEqual(data["constants"]["DEFAULT_ENV_FILE"], ".dev.vars.prod")
        self.assertEqual(data["constants"]["DEFAULT_OUT"], ".secrets/admin-key.env")
        self.assertEqual(
            data["constants"]["ENV_PRESETS"],
            {
                "prod": {
                    "baseUrl": "https://arboladoabiertobq.wsalas.com",
                    "envFile": ".dev.vars.prod",
                    "out": ".secrets/admin-key.env",
                },
                "dev": {
                    "baseUrl": "https://arbolado-abierto-baq-dev.wsalas.workers.dev",
                    "envFile": ".dev.vars.dev",
                    "out": ".secrets/admin-key-dev.env",
                },
            },
        )
        defaults = data["defaults"]
        self.assertEqual(defaults["environment"], "prod")
        self.assertEqual(defaults["baseUrl"], "https://arboladoabiertobq.wsalas.com")
        self.assertEqual(defaults["endpoint"], "https://arboladoabiertobq.wsalas.com/api/v1/admin/keys")
        self.assertEqual(defaults["envFile"], ".dev.vars.prod")
        self.assertEqual(defaults["out"], ".secrets/admin-key.env")
        self.assertEqual(defaults["label"], "Admin prod")
        dev = data["dev"]
        self.assertEqual(dev["environment"], "dev")
        self.assertEqual(dev["baseUrl"], "https://arbolado-abierto-baq-dev.wsalas.workers.dev")
        self.assertEqual(dev["endpoint"], "https://arbolado-abierto-baq-dev.wsalas.workers.dev/api/v1/admin/keys")
        self.assertEqual(dev["envFile"], ".dev.vars.dev")
        self.assertEqual(dev["out"], ".secrets/admin-key-dev.env")
        dev_override = data["devOverride"]
        self.assertEqual(dev_override["environment"], "dev")
        self.assertEqual(dev_override["baseUrl"], "https://dev.example.com")
        self.assertEqual(dev_override["endpoint"], "https://dev.example.com/api/v1/admin/keys")
        self.assertEqual(dev_override["envFile"], "custom.env")
        self.assertEqual(dev_override["out"], "custom-key.env")
        prod_override = data["prodOverride"]
        self.assertEqual(prod_override["baseUrl"], "https://prod.example.com")
        self.assertEqual(prod_override["endpoint"], "https://prod.example.com/api/v1/admin/keys")
        self.assertEqual(prod_override["envFile"], "prod.env")
        self.assertEqual(prod_override["out"], "prod-key.env")
        self.assertEqual(data["help"], {"help": True})
        self.assertEqual(len(data["errors"]), 5)
        for error in data["errors"]:
            self.assertIsNotNone(error)
            self.assertEqual(error["exitCode"], 1)
            self.assertTrue(error["message"])
        self.assertIn("--env debe ser 'prod' o 'dev'", data["errors"][0]["message"])
        self.assertIn("--env-file no puede estar vacío", data["errors"][1]["message"])
        self.assertIn("--out no puede estar vacío", data["errors"][2]["message"])
        self.assertIn("--expires-days debe ser un entero entre 1 y 3650", data["errors"][3]["message"])
        self.assertIn("Argumentos inválidos", data["errors"][4]["message"])

    def test_script_help_and_syntax(self):
        check = subprocess.run(["node", "--check", str(SCRIPT)], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(check.returncode, 0, check.stderr)
        helped = subprocess.run(
            ["node", str(SCRIPT), "--help"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
        )
        self.assertEqual(helped.returncode, 0, helped.stderr)
        self.assertIn("--env", helped.stdout)
        self.assertIn(".dev.vars.prod", helped.stdout)
        self.assertIn(".dev.vars.dev", helped.stdout)
        self.assertIn(".secrets/admin-key-dev.env", helped.stdout)
        self.assertIn("--dry-run", helped.stdout)


if __name__ == "__main__":
    unittest.main()
