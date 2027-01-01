import json
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "create_invitation.mjs"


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


class CreateInvitationCliTest(unittest.TestCase):
    def test_parse_args_defaults_and_validation(self):
        script = f"""
import {{ parseCliArgs, buildRequestBody, DEFAULT_BASE_URL, DEFAULT_ENV_FILE }} from {json.dumps(SCRIPT.as_uri())};
const ok = parseCliArgs(['--label', 'Equipo norte']);
const dev = parseCliArgs(['--label', 'Equipo dev', '--env', 'dev']);
const devOverride = parseCliArgs([
  '--label', 'Dev override', '--env', 'dev',
  '--base-url', 'https://dev.example.com/', '--env-file', 'custom-admin.env',
]);
const custom = parseCliArgs([
  '--label', '  Colaborador  ', '--role', 'reviewer', '--expires-days', '3', '--key-days', '30',
  '--base-url', 'https://example.com/', '--json', '--dry-run',
]);
const help = parseCliArgs(['--help']);
const errors = [];
for (const args of [
  [], ['--label', '  '], ['--label', 'x'.repeat(81)],
  ['--label', 'x', '--expires-days', '0'], ['--label', 'x', '--expires-days', '31'],
  ['--label', 'x', '--expires-days', '1.5'], ['--label', 'x', '--key-days', '0'],
  ['--label', 'x', '--key-days', '366'], ['--label', 'x', '--base-url', 'ftp://example.com'],
  ['--label', 'x', '--role', 'admin'], ['--label', 'x', '--nope'],
  ['--label', 'x', '--env', 'staging'],
]) {{
  try {{ parseCliArgs(args); errors.push(null); }}
  catch (error) {{ errors.push({{ exitCode: error.exitCode, message: error.message }}); }}
}}
console.log(JSON.stringify({{
  defaults: {{ baseUrl: DEFAULT_BASE_URL, envFile: DEFAULT_ENV_FILE }},
  ok,
  dev,
  devOverride,
  custom,
  help,
  body: buildRequestBody(ok),
  customBody: buildRequestBody(custom),
  errors,
}}));
"""
        data = run_node(script)
        self.assertEqual(data["defaults"], {
            "baseUrl": "https://arboladoabiertobq.wsalas.com",
            "envFile": ".secrets/admin-key.env",
        })
        ok = data["ok"]
        self.assertEqual(ok["label"], "Equipo norte")
        self.assertEqual(ok["role"], "collaborator")
        self.assertEqual(ok["expiresDays"], 7)
        self.assertEqual(ok["keyDays"], 90)
        self.assertEqual(ok["baseUrl"], "https://arboladoabiertobq.wsalas.com")
        self.assertEqual(ok["endpoint"], "https://arboladoabiertobq.wsalas.com/api/v1/admin/invitations")
        self.assertFalse(ok["json"])
        self.assertFalse(ok["dryRun"])
        self.assertFalse(ok["help"])
        self.assertEqual(ok["environment"], "prod")
        self.assertEqual(ok["envFile"], ".secrets/admin-key.env")
        dev = data["dev"]
        self.assertEqual(dev["environment"], "dev")
        self.assertEqual(dev["baseUrl"], "https://arbolado-abierto-baq-dev.wsalas.workers.dev")
        self.assertEqual(dev["endpoint"], "https://arbolado-abierto-baq-dev.wsalas.workers.dev/api/v1/admin/invitations")
        self.assertEqual(dev["envFile"], ".secrets/admin-key-dev.env")
        self.assertEqual(dev["role"], "collaborator")
        dev_override = data["devOverride"]
        self.assertEqual(dev_override["environment"], "dev")
        self.assertEqual(dev_override["baseUrl"], "https://dev.example.com")
        self.assertEqual(dev_override["envFile"], "custom-admin.env")
        custom = data["custom"]
        self.assertEqual(custom["label"], "Colaborador")
        self.assertEqual(custom["role"], "reviewer")
        self.assertEqual(custom["expiresDays"], 3)
        self.assertEqual(custom["keyDays"], 30)
        self.assertEqual(custom["baseUrl"], "https://example.com")
        self.assertEqual(custom["endpoint"], "https://example.com/api/v1/admin/invitations")
        self.assertTrue(custom["json"])
        self.assertTrue(custom["dryRun"])
        self.assertEqual(data["help"], {"help": True})
        self.assertEqual(data["body"], {"label": "Equipo norte", "role": "collaborator", "expires_in_days": 7, "key_valid_days": 90})
        self.assertEqual(data["customBody"], {"label": "Colaborador", "role": "reviewer", "expires_in_days": 3, "key_valid_days": 30})
        self.assertEqual(len(data["errors"]), 12)
        for error in data["errors"]:
            self.assertIsNotNone(error)
            self.assertEqual(error["exitCode"], 1)
            self.assertTrue(error["message"])
        self.assertIn("--label es obligatorio", data["errors"][0]["message"])
        self.assertIn("--expires-days debe ser un entero entre 1 y 30", data["errors"][3]["message"])
        self.assertIn("--key-days debe ser un entero entre 1 y 365", data["errors"][7]["message"])
        self.assertIn("--base-url inválido", data["errors"][8]["message"])
        self.assertIn("--role debe ser 'collaborator' o 'reviewer'", data["errors"][9]["message"])
        self.assertIn("Argumentos inválidos", data["errors"][10]["message"])
        self.assertIn("--env debe ser 'prod' o 'dev'", data["errors"][11]["message"])

    def test_dotenv_parser_and_admin_key_resolution(self):
        with tempfile.TemporaryDirectory() as tmp:
            env_file = Path(tmp) / "admin.env"
            env_file.write_bytes(
                b"\xef\xbb\xbf# comment\nexport AABQ_ADMIN_KEY=\"abc=def\"\nOTHER='single'\nEMPTY=\nNOT_A_LINE\n"
            )
            empty_file = Path(tmp) / "empty.env"
            empty_file.write_text("# sin clave\nFOO=bar\n", encoding="utf-8")
            missing_file = Path(tmp) / "missing.env"
            script = f"""
import {{ parseDotenv, resolveAdminKey }} from {json.dumps(SCRIPT.as_uri())};
import {{ readFileSync }} from 'node:fs';
const parsed = Object.fromEntries(parseDotenv(readFileSync({json.dumps(str(env_file))}, 'utf8')));
const fromEnv = await resolveAdminKey({{ env: {{ AABQ_ADMIN_KEY: 'from-env' }}, envFile: {json.dumps(str(missing_file))} }});
const fromFile = await resolveAdminKey({{ env: {{}}, envFile: {json.dumps(str(env_file))} }});
const failures = {{}};
for (const [name, env, file] of [
  ['missingFile', {{}}, {json.dumps(str(missing_file))}],
  ['missingKey', {{}}, {json.dumps(str(empty_file))}],
]) {{
  try {{ await resolveAdminKey({{ env, envFile: file }}); failures[name] = null; }}
  catch (error) {{ failures[name] = {{ exitCode: error.exitCode, message: error.message }}; }}
}}
console.log(JSON.stringify({{ parsed, fromEnv, fromFile, failures }}));
"""
            data = run_node(script)
            self.assertEqual(data["parsed"], {"AABQ_ADMIN_KEY": "abc=def", "OTHER": "single", "EMPTY": ""})
            self.assertEqual(data["fromEnv"]["secret"], "from-env")
            self.assertIn("entorno", data["fromEnv"]["source"])
            self.assertEqual(data["fromFile"]["secret"], "abc=def")
            self.assertIn("archivo", data["fromFile"]["source"])
            for name in ("missingFile", "missingKey"):
                failure = data["failures"][name]
                self.assertIsNotNone(failure)
                self.assertEqual(failure["exitCode"], 1)
                self.assertIn("AABQ_ADMIN_KEY", failure["message"])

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
        self.assertIn("--label", helped.stdout)
        self.assertIn("--role", helped.stdout)
        self.assertIn("--dry-run", helped.stdout)


if __name__ == "__main__":
    unittest.main()
