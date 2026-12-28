"""Tests for scripts/merge_submissions.py and the v2 compact encoder / stats recomputation."""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_openapi  # noqa: E402
import census_snapshot as cs  # noqa: E402
import generate_static_api as gsa  # noqa: E402
import merge_submissions as ms  # noqa: E402

REAL_CENSO = ROOT / "public" / "censo"
BATCH_ID = "exp_00000000000000000000000001"
BATCH_CREATED = "2026-12-28T10:00:00.000Z"
SUBMISSION_1 = "sub_00000000000000000000000001"
SUBMISSION_2 = "sub_00000000000000000000000002"


def species_entry(name: str, slug: str, common: str, family: str, form: str, origin: str, genus: str, abundance: int) -> dict:
    return {
        "name": name,
        "slug": slug,
        "common": common,
        "family": family,
        "form": form,
        "origin": origin,
        "genus": genus,
        "abundance": abundance,
    }


def addition_tree(
    id: str = "AP-20261228-000001",
    submission_id: str = SUBMISSION_1,
    **overrides,
) -> dict:
    tree = {
        "id": id,
        "submission_id": submission_id,
        "lat": 10.98,
        "lon": -74.78,
        "sp": "Mangifera indica",
        "cn": "Mango criollo",
        "family": "Anacardiaceae",
        "form": "Tree",
        "origin": "Exotic",
        "h": 12.0,
        "dbh": 30.0,
        "trunk": 2,
        "estado": "Sano",
        "riesgo": "ninguno",
        "empl": "AN - Anden",
        "barrio": "BARRIO ABAJO",
        "source": "aporte_ciudadano",
    }
    tree.update(overrides)
    return tree


def build_ndjson(
    trees: list[dict],
    *,
    batch_id: str = BATCH_ID,
    created_at: str = BATCH_CREATED,
    tree_count: int | None = None,
    raw_lines: list[str] | None = None,
) -> bytes:
    if raw_lines is not None:
        return ("\n".join(raw_lines) + "\n").encode("utf-8")
    header = {
        "type": "export_batch",
        "batch_id": batch_id,
        "created_at": created_at,
        "tree_count": len(trees) if tree_count is None else tree_count,
    }
    lines = [json.dumps(header, separators=(",", ":"))]
    for tree in trees:
        lines.append(json.dumps({"type": "addition", "tree": tree}, ensure_ascii=False, separators=(",", ":")))
    return ("\n".join(lines) + "\n").encode("utf-8")


def make_mini_censo(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    species = [
        species_entry("Mangifera indica", "mangifera_indica", "Mango", "Anacardiaceae", "Tree", "Exotic", "Mangifera", 1),
        species_entry("Roystonea regia", "roystonea_regia", "Palma real", "Arecaceae", "Palm", "Exotic", "Roystonea", 1),
    ]
    trees = {
        "count": 2,
        "dict": {
            "sp": ["Mangifera indica", "Roystonea regia"],
            "estado": ["", "Sano"],
            "riesgo": ["", "ninguno", "inusual_fixture"],
            "empl": ["", "AN - Anden"],
            "barrio": ["BARRIO ABAJO"],
        },
        "lat": [10.99, 10.995],
        "lon": [-74.8, -74.79],
        "id": ["BAQ-0002-1-1", "BV-2-00001"],
        "sp": [0, 1],
        "h": [10, 8],
        "dbh": [None, 20],
        "trunk": [None, 1],
        "estado": [0, 1],
        "riesgo": [0, 1],
        "empl": [0, 1],
        "barrio": [0, 0],
    }
    meta = {
        "nombre": "Censo de prueba",
        "descripcion": "Fixture",
        "generado": "2026-12-26",
        "conteos": {"total": 2, "identificados": 2, "sinIdentificar": 0, "especies": 2},
        "fuentes": [{"nombre": "Barrio Abajo"}],
    }
    stats = {
        "fuente": "Censo total de Arbolado Abierto BAQ",
        "individuals": 2,
        "fuentes": {"barrio_abajo_2023": 5},
    }
    (root / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    (root / "stats.json").write_text(json.dumps(stats, ensure_ascii=False), encoding="utf-8")
    (root / "species.json").write_text(json.dumps({"species": species}, ensure_ascii=False), encoding="utf-8")
    (root / "trees.json").write_text(json.dumps(trees, ensure_ascii=False), encoding="utf-8")
    return root


class MergeFixtureTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="merge-test-")
        self.tmp = Path(self._tmp.name)
        self.censo = make_mini_censo(self.tmp / "censo")
        self.api = self.tmp / "api" / "v1"
        self.catalog = self.tmp / "catalog.json"
        self.openapi = self.tmp / "openapi.json"
        self.batch_path = self.tmp / "batch.ndjson"
        self.batch_path.write_bytes(build_ndjson([addition_tree()]))

    def tearDown(self):
        self._tmp.cleanup()

    def apply(self, plan=None):
        plan = plan or ms.plan_merge(self.batch_path, self.censo)
        return ms.apply_merge(plan, self.api, self.catalog, self.openapi)

    def test_apply_merge_updates_snapshot_stats_and_static_api(self):
        plan = ms.plan_merge(self.batch_path, self.censo)
        self.assertEqual(plan["status"], "applicable")
        self.assertEqual(plan["snapshot_version"], "2026-12-28")
        self.assertEqual(len(plan["new_items"]), 1)

        receipt = self.apply(plan)
        raw = self.batch_path.read_bytes()
        self.assertEqual(
            receipt,
            {
                "batch_id": BATCH_ID,
                "checksum": f"sha256:{hashlib.sha256(raw).hexdigest()}",
                "tree_count": 1,
                "snapshot_version": "2026-12-28",
            },
        )

        trees_doc = json.loads((self.censo / "trees.json").read_text(encoding="utf-8"))
        self.assertEqual(trees_doc["count"], 3)
        for field in ("cn", "family", "form", "origin", "source", "submission_id"):
            self.assertIn(field, trees_doc["dict"])
            self.assertEqual(len(trees_doc[field]), 3)
            self.assertIsNone(trees_doc[field][0], field)
            self.assertIsNone(trees_doc[field][1], field)
            self.assertIsNotNone(trees_doc[field][2], field)
        # Legacy arrays keep base entries and append the addition.
        self.assertEqual(trees_doc["id"], ["BAQ-0002-1-1", "BV-2-00001", "AP-20261228-000001"])
        self.assertEqual(trees_doc["lat"][:2], [10.99, 10.995])
        self.assertEqual(trees_doc["lat"][2], 10.98)
        self.assertEqual(trees_doc["sp"][:2], [0, 1])

        meta = json.loads((self.censo / "meta.json").read_text(encoding="utf-8"))
        self.assertEqual(meta["version"], "2026-12-28")
        self.assertEqual(meta["generado"], "2026-12-28")
        self.assertEqual(meta["conteos"], {"total": 3, "identificados": 3, "sinIdentificar": 0, "especies": 2})
        self.assertEqual(meta["aportes"]["aprobados"], 1)
        self.assertEqual(meta["aportes"]["ultimoExport"], BATCH_CREATED)
        self.assertEqual(
            meta["aportes"]["batches"],
            [
                {
                    "id": BATCH_ID,
                    "checksum": receipt["checksum"],
                    "tree_count": 1,
                    "version": "2026-12-28",
                    "created_at": BATCH_CREATED,
                }
            ],
        )
        self.assertEqual(meta["fuentes"], [{"nombre": "Barrio Abajo"}])

        species_doc = json.loads((self.censo / "species.json").read_text(encoding="utf-8"))
        abundances = {entry["name"]: entry["abundance"] for entry in species_doc["species"]}
        self.assertEqual(abundances, {"Mangifera indica": 2, "Roystonea regia": 1})
        self.assertEqual(species_doc["species"][0]["name"], "Mangifera indica")

        stats = json.loads((self.censo / "stats.json").read_text(encoding="utf-8"))
        self.assertEqual(stats["individuals"], 3)
        self.assertEqual(stats["identified"], 3)
        self.assertEqual(stats["unidentified"], 0)
        self.assertEqual(stats["species"], 2)
        self.assertEqual(stats["forms"], {"Tree": 2, "Palm": 1})
        self.assertEqual(stats["estado"], {"Sin dato": 1, "Sano": 2})
        self.assertEqual(stats["riesgo"], {"sin_dato": 1, "ninguno": 2})
        self.assertEqual(stats["emplazamiento"], {"Sin dato": 1, "AN - Anden": 2})
        self.assertEqual(stats["fuentes"], {"barrio_abajo_2023": 5, "aporte_ciudadano": 1})
        self.assertEqual(stats["topSpecies"][0], {"name": "Mangifera indica", "common": "Mango", "count": 2, "form": "Tree"})
        self.assertEqual(stats["altura"], {"min": 8, "max": 12.0, "mediana": 10})

        snapshot = cs.load_snapshot(self.censo)
        self.assertEqual(len(snapshot.public_trees), 3)
        by_id = {tree["id"]: tree for tree in snapshot.public_trees}
        self.assertEqual(by_id["AP-20261228-000001"], addition_tree())
        self.assertEqual(by_id["BAQ-0002-1-1"]["source"], "barrio_abajo_2023")
        self.assertEqual(by_id["BV-2-00001"]["source"], "barranquilla_verde_2026")
        self.assertNotIn("submission_id", by_id["BAQ-0002-1-1"])

        index = json.loads((self.api / "index.json").read_text(encoding="utf-8"))
        self.assertEqual(index["version"], "2026-12-28")
        self.assertEqual(index["counts"]["trees"], 3)
        tile_cell = cs.cell_for(10.98, -74.78)
        tile = json.loads((self.api / "tiles" / f"{tile_cell}.json").read_text(encoding="utf-8"))
        addition_in_tile = [tree for tree in tile["trees"] if tree["id"] == "AP-20261228-000001"]
        self.assertEqual(addition_in_tile, [addition_tree()])
        species_file = json.loads((self.api / "species" / "mangifera_indica.json").read_text(encoding="utf-8"))
        self.assertEqual(species_file["count"], 2)
        self.assertEqual(species_file["species"]["abundance"], 2)
        self.assertEqual(
            (self.api / "meta.json").read_bytes(), (self.censo / "meta.json").read_bytes()
        )
        self.assertEqual(gsa.check(self.censo, self.api), 0)

        # Staged OpenAPI and catalog must reflect the staged census enums, not the repo default.
        openapi = json.loads(self.openapi.read_text(encoding="utf-8"))
        riesgo_enum = openapi["components"]["schemas"]["SubmissionInput"]["properties"]["riesgo"]["enum"]
        self.assertIn("inusual_fixture", riesgo_enum)
        catalog = json.loads(self.catalog.read_text(encoding="utf-8"))
        self.assertIn("inusual_fixture", catalog["enums"]["riesgo"])
        self.assertNotIn("inusual_fixture", build_openapi.render().decode("utf-8"))
        self.assertEqual(openapi, json.loads(build_openapi.render(self.censo)))

        # Already merged: identical batch is a no-op with the same receipt.
        before = {name: (self.censo / name).read_bytes() for name in ("trees.json", "species.json", "stats.json", "meta.json")}
        plan_again = ms.plan_merge(self.batch_path, self.censo)
        self.assertEqual(plan_again["status"], "already_merged")
        receipt_again = self.apply(plan_again)
        self.assertEqual(receipt_again, receipt)
        after = {name: (self.censo / name).read_bytes() for name in before}
        self.assertEqual(before, after)

    def test_check_mode_and_cli_exit_codes(self):
        original = {p.name: p.read_bytes() for p in self.censo.iterdir()}
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = ms.main(["--batch", str(self.batch_path), "--check", "--censo-dir", str(self.censo)])
        self.assertEqual(code, 0)
        summary = json.loads(stdout.getvalue())
        self.assertEqual(
            summary,
            {
                "batch_id": BATCH_ID,
                "checksum": f"sha256:{hashlib.sha256(self.batch_path.read_bytes()).hexdigest()}",
                "tree_count": 1,
                "status": "applicable",
                "snapshot_version": "2026-12-28",
            },
        )
        self.assertEqual({p.name: p.read_bytes() for p in self.censo.iterdir()}, original)

        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = ms.main([
                "--batch", str(self.batch_path),
                "--censo-dir", str(self.censo),
                "--api-dir", str(self.api),
                "--catalog", str(self.catalog),
                "--openapi", str(self.openapi),
            ])
        self.assertEqual(code, 0)
        self.assertIn("snapshot_version", json.loads(stdout.getvalue()))
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = ms.main(["--batch", str(self.batch_path), "--check", "--censo-dir", str(self.censo)])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(stdout.getvalue())["status"], "already_merged")

        bad = self.tmp / "bad.ndjson"
        bad.write_bytes(build_ndjson([addition_tree()], tree_count=2))
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            code = ms.main(["--batch", str(bad), "--check", "--censo-dir", str(self.censo)])
        self.assertEqual(code, 1)
        self.assertIn("tree_count", stderr.getvalue())

    def test_rejects_validation_errors(self):
        bad_trees = [
            addition_tree(id="AP-1"),
            addition_tree(source="barrio_abajo_2023"),
            addition_tree(submission_id="not-a-sub"),
            addition_tree(lat=10.5),
            addition_tree(lon=-75.0),
            addition_tree(lat=10.1234567),
            addition_tree(sp="Especie fantasma"),
            addition_tree(cn=""),
            addition_tree(family="Otra"),
            addition_tree(form="Palm"),
            addition_tree(origin="Unknown"),
            addition_tree(height_m=99),
            addition_tree(h=100),
            addition_tree(dbh=0),
            addition_tree(trunk=0),
            addition_tree(trunk=2.5),
            addition_tree(estado="Raro"),
            addition_tree(riesgo="raro"),
            addition_tree(empl=""),
            addition_tree(barrio=None),
            addition_tree(computed_extra=1),
        ]
        for index, tree in enumerate(bad_trees):
            path = self.tmp / f"bad-{index}.ndjson"
            path.write_bytes(build_ndjson([tree]))
            with self.assertRaises(ms.MergeError, msg=json.dumps(tree)):
                ms.plan_merge(path, self.censo)

        # Missing required field / extra key.
        partial = addition_tree()
        del partial["cn"]
        path = self.tmp / "missing-field.ndjson"
        path.write_bytes(build_ndjson([partial]))
        with self.assertRaises(ms.MergeError):
            ms.plan_merge(path, self.censo)

        # Duplicate ids / submission ids inside the batch.
        dup_id = self.tmp / "dup-id.ndjson"
        dup_id.write_bytes(build_ndjson([addition_tree(), addition_tree(submission_id=SUBMISSION_2, cn="Otro")]))
        with self.assertRaisesRegex(ms.MergeError, "duplicado"):
            ms.plan_merge(dup_id, self.censo)
        dup_sub = self.tmp / "dup-sub.ndjson"
        dup_sub.write_bytes(build_ndjson([addition_tree(), addition_tree(id="AP-20261228-000002")]))
        with self.assertRaisesRegex(ms.MergeError, "duplicado"):
            ms.plan_merge(dup_sub, self.censo)

        # Malformed files.
        malformed = [
            b"{}\n",
            b"not json\n",
            build_ndjson([addition_tree()]).rstrip(b"\n"),
            b'{"type":"export_batch","batch_id":"bad","created_at":"2026-12-28T10:00:00.000Z","tree_count":0}\n',
            b'{"type":"export_batch","batch_id":"' + BATCH_ID.encode() + b'","created_at":"nope","tree_count":0}\n',
            b'{"type":"export_batch","batch_id":"' + BATCH_ID.encode() + b'","created_at":"2026-12-28T10:00:00.000Z","tree_count":0}\n\n',
            b"",
        ]
        for index, content in enumerate(malformed):
            path = self.tmp / f"malformed-{index}.ndjson"
            path.write_bytes(content)
            with self.assertRaises(ms.MergeError, msg=repr(content)):
                ms.plan_merge(path, self.censo)

        # Unidentified addition is valid only with canonical DTO.
        unidentified = addition_tree(sp="Sin identificar", cn="Sin identificar", family=None, origin="Unknown", form="Shrub")
        bad_unidentified = addition_tree(sp="Sin identificar", cn="Sin identificar", family=None, origin="Native", form="Shrub")
        for name, tree in (("good", unidentified), ("bad", bad_unidentified)):
            path = self.tmp / f"unidentified-{name}.ndjson"
            path.write_bytes(build_ndjson([tree]))
            if name == "good":
                self.assertEqual(ms.plan_merge(path, self.censo)["status"], "applicable")
            else:
                with self.assertRaises(ms.MergeError):
                    ms.plan_merge(path, self.censo)

    def test_conflicts_partial_and_mixed_batches(self):
        self.apply()

        # Same id/submission_id with different content -> conflict.
        conflict_path = self.tmp / "conflict.ndjson"
        conflict_path.write_bytes(build_ndjson([addition_tree(cn="Mango distinto")], batch_id="exp_00000000000000000000000002"))
        with self.assertRaisesRegex(ms.MergeError, "Conflicto"):
            ms.plan_merge(conflict_path, self.censo)

        # Same submission_id under a different new id -> conflict.
        sub_conflict = self.tmp / "sub-conflict.ndjson"
        sub_conflict.write_bytes(
            build_ndjson(
                [addition_tree(id="AP-20261228-000002", submission_id=SUBMISSION_1)],
                batch_id="exp_00000000000000000000000002",
            )
        )
        with self.assertRaisesRegex(ms.MergeError, "submission_id"):
            ms.plan_merge(sub_conflict, self.censo)

        # Partial / mixed batch (one identical existing + one new) -> rejected.
        mixed = self.tmp / "mixed.ndjson"
        mixed.write_bytes(
            build_ndjson(
                [
                    addition_tree(),
                    addition_tree(id="AP-20261228-000002", submission_id=SUBMISSION_2, cn="Otro"),
                ],
                batch_id="exp_00000000000000000000000002",
            )
        )
        with self.assertRaisesRegex(ms.MergeError, "parcialmente"):
            ms.plan_merge(mixed, self.censo)

        # Same batch id recorded with a different checksum -> failure.
        different = self.tmp / "different-same-batch.ndjson"
        different.write_bytes(build_ndjson([addition_tree(cn="Mango distinto")]))
        with self.assertRaises(ms.MergeError):
            ms.plan_merge(different, self.censo)

    def test_v2_encoder_is_additive_and_roundtrips(self):
        trees_doc = json.loads((self.censo / "trees.json").read_text(encoding="utf-8"))
        snapshot = cs.load_snapshot(self.censo)
        first = addition_tree()
        second = addition_tree(id="AP-20261229-000001", submission_id=SUBMISSION_2, cn="Mango 2", form="Tree")
        encoded_v1 = cs.encode_compact_v2(trees_doc, [first])
        species = {entry["name"]: entry for entry in snapshot.species_entries}
        decoded = cs.decode_public_trees(encoded_v1, species)
        self.assertEqual(decoded, sorted(snapshot.public_trees + [first], key=lambda tree: tree["id"]))
        self.assertIsNone(encoded_v1["cn"][0])
        self.assertEqual(encoded_v1["cn"][2], 0)

        encoded_again = cs.encode_compact_v2(encoded_v1, [second])
        self.assertEqual(encoded_again["count"], 4)
        decoded_again = cs.decode_public_trees(encoded_again, species)
        self.assertEqual(
            decoded_again,
            sorted(snapshot.public_trees + [first, second], key=lambda tree: tree["id"]),
        )

        # Unidentified v2 form override is preserved while cn/family/origin stay canonical.
        unidentified = addition_tree(sp="Sin identificar", cn="Sin identificar", family=None, origin="Unknown", form="Shrub")
        encoded_unidentified = cs.encode_compact_v2(trees_doc, [unidentified])
        decoded_unidentified = cs.decode_public_trees(encoded_unidentified, species)
        self.assertEqual(
            next(tree for tree in decoded_unidentified if tree["id"] == "AP-20261228-000001"),
            unidentified,
        )


    def _snapshot_outputs(self) -> dict:
        return {
            "censo": {
                path.name: path.read_bytes()
                for path in sorted(self.censo.iterdir())
                if path.is_file()
            },
            "api": {
                path.relative_to(self.api).as_posix(): path.read_bytes()
                for path in sorted(self.api.rglob("*"))
                if path.is_file()
            }
            if self.api.exists()
            else None,
            "catalog": self.catalog.read_bytes() if self.catalog.exists() else None,
            "openapi": self.openapi.read_bytes() if self.openapi.exists() else None,
        }

    def _merge_leftovers(self) -> list[str]:
        roots = {self.tmp, self.censo.parent, self.api.parent, self.catalog.parent, self.openapi.parent}
        leftovers = []
        for root in roots:
            if root.exists():
                leftovers.extend(
                    str(path.relative_to(self.tmp))
                    for path in root.rglob("*")
                    if ".merge-staging-" in path.name or ".merge-backup-" in path.name
                )
        return leftovers

    def _seed_initial_outputs(self) -> None:
        gsa.generate(self.censo, self.api)
        self.catalog.write_bytes(b"initial-catalog\n")
        self.openapi.write_bytes(b"initial-openapi\n")

    def test_replaying_older_batch_keeps_original_record_version(self):
        batch_a = self.batch_path
        self.apply()
        batch_b = self.tmp / "batch-b.ndjson"
        batch_b.write_bytes(
            build_ndjson(
                [addition_tree(id="AP-20261229-000001", submission_id=SUBMISSION_2, cn="Mango B")],
                batch_id="exp_00000000000000000000000002",
                created_at="2026-12-29T10:00:00.000Z",
            )
        )
        receipt_b = self.apply(ms.plan_merge(batch_b, self.censo))
        self.assertEqual(receipt_b["snapshot_version"], "2026-12-29")
        meta = json.loads((self.censo / "meta.json").read_text(encoding="utf-8"))
        self.assertEqual(meta["version"], "2026-12-29")
        self.assertEqual(meta["generado"], "2026-12-29")
        before = self._snapshot_outputs()

        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            code = ms.main(["--batch", str(batch_a), "--check", "--censo-dir", str(self.censo)])
        self.assertEqual(code, 0)
        summary = json.loads(stdout.getvalue())
        self.assertEqual(summary["status"], "already_merged")
        self.assertEqual(summary["snapshot_version"], "2026-12-28")
        self.assertEqual(summary["batch_id"], BATCH_ID)

        plan_a = ms.plan_merge(batch_a, self.censo)
        self.assertEqual(plan_a["snapshot_version"], "2026-12-28")
        receipt_a = ms.apply_merge(plan_a, self.api, self.catalog, self.openapi)
        self.assertEqual(receipt_a["snapshot_version"], "2026-12-28")
        self.assertEqual(receipt_a["checksum"], summary["checksum"])
        self.assertEqual(receipt_a["tree_count"], 1)
        self.assertEqual(self._snapshot_outputs(), before)
        self.assertEqual(self._merge_leftovers(), [])

    def test_transaction_rolls_back_on_staging_and_post_commit_failures(self):
        from unittest import mock

        self._seed_initial_outputs()
        before = self._snapshot_outputs()
        self.assertIsNotNone(before["api"])
        self.assertEqual(before["catalog"], b"initial-catalog\n")
        self.assertEqual(before["openapi"], b"initial-openapi\n")

        # Failure while building staged outputs (before swapping anything).
        with mock.patch.object(ms.build_worker_catalog, "render", side_effect=RuntimeError("staging boom")):
            with self.assertRaises(RuntimeError):
                self.apply()
        self.assertEqual(self._snapshot_outputs(), before)
        self.assertEqual(self._merge_leftovers(), [])

        # Failure during staging API generation.
        with mock.patch.object(ms.gsa, "generate", side_effect=RuntimeError("api staging boom")):
            with self.assertRaises(RuntimeError):
                self.apply()
        self.assertEqual(self._snapshot_outputs(), before)
        self.assertEqual(self._merge_leftovers(), [])

        # Failure AFTER all targets have been swapped (post-commit verification).
        with mock.patch.object(ms, "verify_written_snapshot", side_effect=RuntimeError("post-commit boom")):
            with self.assertRaises(RuntimeError):
                self.apply()
        self.assertEqual(self._snapshot_outputs(), before)
        self.assertEqual(self._merge_leftovers(), [])
        self.assertEqual(
            [path.name for path in self.tmp.iterdir() if path.name.startswith(".v1.merge-")],
            [],
        )

        # Without failures the same merge succeeds and leaves no temporary artifacts.
        receipt = self.apply()
        self.assertEqual(receipt["snapshot_version"], "2026-12-28")
        self.assertEqual(self._merge_leftovers(), [])
        after = self._snapshot_outputs()
        self.assertNotEqual(after["censo"]["trees.json"], before["censo"]["trees.json"])
        self.assertNotEqual(after["api"], before["api"])
        self.assertNotEqual(after["catalog"], before["catalog"])
        self.assertNotEqual(after["openapi"], before["openapi"])


class RealSnapshotRecomputeTest(unittest.TestCase):
    def test_recompute_matches_committed_stats_and_species(self):
        snapshot = cs.load_snapshot(REAL_CENSO)
        existing_stats = json.loads((REAL_CENSO / "stats.json").read_text(encoding="utf-8"))
        computed = cs.recompute_stats(snapshot.public_trees, snapshot.species_entries, existing_stats)
        for key, value in existing_stats.items():
            if key == "fuentes":
                continue
            self.assertEqual(computed[key], value, key)
        for key, value in existing_stats["fuentes"].items():
            self.assertEqual(computed["fuentes"][key], value, f"fuentes.{key}")
        self.assertEqual(computed["fuentes"]["barrio_abajo_2023"], 1256)
        self.assertEqual(computed["fuentes"]["aporte_ciudadano"], 0)

        updated = cs.recompute_species_entries(snapshot.species_entries, snapshot.public_trees)
        self.assertEqual(
            [(entry["name"], entry["abundance"]) for entry in updated],
            [(entry["name"], entry["abundance"]) for entry in snapshot.species_entries],
        )

        meta = json.loads((REAL_CENSO / "meta.json").read_text(encoding="utf-8"))
        self.assertEqual(computed["individuals"], meta["conteos"]["total"])
        self.assertEqual(computed["identified"], meta["conteos"]["identificados"])
        self.assertEqual(computed["unidentified"], meta["conteos"]["sinIdentificar"])
        self.assertEqual(computed["species"], meta["conteos"]["especies"])


if __name__ == "__main__":
    unittest.main()
