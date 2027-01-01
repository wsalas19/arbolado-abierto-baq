"""Tests for the generated static read API (public/api/v1/) and OpenAPI artifact."""

from __future__ import annotations

import contextlib
import io
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_openapi  # noqa: E402
import build_worker_catalog as bwc  # noqa: E402
import census_snapshot as cs  # noqa: E402
import generate_static_api as gsa  # noqa: E402

CENSO_DIR = ROOT / "public" / "censo"
COMMITTED_API_DIR = ROOT / "public" / "api" / "v1"
OPENAPI_PATH = ROOT / "public" / "api" / "openapi.json"
HEADERS_PATH = ROOT / "public" / "_headers"
EXPECTED_TOTAL = 38519
EXPECTED_IDENTIFIED = 38483
EXPECTED_UNIDENTIFIED = 36
EXPECTED_SPECIES = 178
EXPECTED_CELLS = 341
EXPECTED_BARRIOS = 39


def _read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


class StaticApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory(prefix="static-api-test-")
        cls.out = Path(cls._tmp.name) / "v1"
        cls.summary = gsa.generate(CENSO_DIR, cls.out)
        cls.snapshot = cs.load_snapshot(CENSO_DIR)
        cls.dart_by_id = {tree["id"]: tree for tree in cls.snapshot.public_trees}
        cls.index = _read_json(cls.out / "index.json")
        cls.species_index = _read_json(cls.out / "species" / "index.json")
        cls.meta = _read_json(CENSO_DIR / "meta.json")

        cls.tile_files = sorted(p for p in (cls.out / "tiles").glob("*.json"))
        cls.tile_trees = {}
        cls.tile_cells = {}
        for path in cls.tile_files:
            tile = _read_json(path)
            cls.tile_cells[tile["cell"]] = tile
            for tree in tile["trees"]:
                assert tree["id"] not in cls.tile_trees
                cls.tile_trees[tree["id"]] = tree

        cls.expected_by_species = {}
        for tree in cls.snapshot.public_trees:
            cls.expected_by_species.setdefault(tree["sp"], []).append(tree)
        cls.expected_by_barrio = {}
        for tree in cls.snapshot.public_trees:
            cls.expected_by_barrio.setdefault(tree["barrio"], []).append(tree)

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def test_baseline_counts_and_slugs(self):
        counts = self.index["counts"]
        self.assertEqual(counts, {
            "trees": EXPECTED_TOTAL,
            "identified": EXPECTED_IDENTIFIED,
            "unidentified": EXPECTED_UNIDENTIFIED,
            "species": EXPECTED_SPECIES,
        })
        self.assertEqual(len(self.tile_files), EXPECTED_CELLS)
        self.assertEqual(len(self.tile_trees), EXPECTED_TOTAL)

        species_files = sorted(p.stem for p in (self.out / "species").glob("*.json") if p.name != "index.json")
        self.assertEqual(len(species_files), EXPECTED_SPECIES)
        self.assertEqual(len(set(species_files)), EXPECTED_SPECIES)
        species_index_slugs = [s["slug"] for s in self.species_index["species"]]
        self.assertEqual(sorted(species_index_slugs), species_files)

        barrio_files = sorted(p.stem for p in (self.out / "barrios").glob("*.json"))
        self.assertEqual(len(barrio_files), EXPECTED_BARRIOS)
        self.assertEqual(len(set(barrio_files)), EXPECTED_BARRIOS)
        barrio_index_slugs = [b["slug"] for b in self.index["barrios"]]
        self.assertEqual(sorted(barrio_index_slugs), barrio_files)
        self.assertEqual(set(species_files) & set(barrio_files), set())

        self.assertEqual(self.species_index["count"], EXPECTED_SPECIES)
        self.assertTrue(all("count" in b and "name" in b for b in self.index["barrios"]))

    def test_baq_cell_example(self):
        self.assertEqual(cs.cell_for(10.988814, -74.780664), "4395_-29913")
        tile = self.tile_cells["4395_-29913"]
        self.assertEqual(tile["count"], 78)
        self.assertEqual(tile["count"], len(tile["trees"]))
        baq = next(tree for tree in tile["trees"] if tree["id"] == "BAQ-0002-1-1")
        self.assertEqual(baq["lat"], 10.988814)
        self.assertEqual(baq["lon"], -74.780664)
        self.assertEqual(baq["sp"], "Plectrocarpa arborea")
        self.assertEqual(baq["cn"], "Guayacán de bola")
        self.assertEqual(baq["family"], "Zygophyllaceae")
        self.assertEqual(baq["form"], "Tree")
        self.assertEqual(baq["origin"], "Native")
        self.assertEqual(baq["h"], 20.1)
        self.assertEqual(baq["dbh"], 15.9)
        self.assertEqual(baq["trunk"], 1)
        self.assertEqual(baq["estado"], "Sin dato")
        self.assertEqual(baq["riesgo"], "sin_dato")
        self.assertEqual(baq["empl"], "Sin dato")
        self.assertEqual(baq["barrio"], "BARRIO ABAJO")
        self.assertEqual(baq["source"], "barrio_abajo_2023")
        self.assertNotIn("submission_id", baq)

    def test_tiles_reconstruct_full_dto_set(self):
        self.assertEqual(len(self.tile_trees), EXPECTED_TOTAL)
        self.assertEqual(self.tile_trees, self.dart_by_id)
        for cell, tile in self.tile_cells.items():
            self.assertEqual(tile["cell"], cell)
            self.assertEqual(tile["version"], self.index["version"])
            self.assertEqual(tile["count"], len(tile["trees"]))
            self.assertEqual(self.index["cells"][cell], tile["count"])
            ids = [tree["id"] for tree in tile["trees"]]
            self.assertEqual(ids, sorted(ids))
            self.assertTrue(
                all(cs.cell_for(tree["lat"], tree["lon"]) == cell for tree in tile["trees"]),
                cell,
            )

    def test_species_reconstruct_identified_trees(self):
        self.assertEqual(len(self.species_index["species"]), EXPECTED_SPECIES)
        self.assertEqual(sum(s["abundance"] for s in self.species_index["species"]), EXPECTED_IDENTIFIED)
        seen = set()
        for summary in self.species_index["species"]:
            data = _read_json(self.out / "species" / f"{summary['slug']}.json")
            self.assertEqual(data["version"], self.index["version"])
            self.assertEqual(data["species"], self.snapshot.species_by_name[summary["name"]])
            self.assertEqual(data["count"], len(data["trees"]))
            self.assertEqual(data["count"], summary["abundance"])
            self.assertEqual(summary["common"], data["species"]["common"])
            self.assertEqual(summary["family"], data["species"]["family"])
            self.assertEqual(summary["form"], data["species"]["form"])
            self.assertEqual(data["trees"], self.expected_by_species[summary["name"]])
            ids = [tree["id"] for tree in data["trees"]]
            self.assertTrue(seen.isdisjoint(ids), summary["name"])
            seen.update(ids)
        identified = {t["id"] for t in self.snapshot.public_trees if t["sp"] != cs.UNIDENTIFIED}
        self.assertEqual(seen, identified)
        self.assertEqual(len(seen), EXPECTED_IDENTIFIED)
        self.assertEqual(set(self.expected_by_species) - {cs.UNIDENTIFIED}, set(self.snapshot.species_by_name))

    def test_barrios_reconstruct_full_set(self):
        seen = set()
        for summary in self.index["barrios"]:
            data = _read_json(self.out / "barrios" / f"{summary['slug']}.json")
            self.assertEqual(data["version"], self.index["version"])
            self.assertEqual(data["barrio"], summary)
            self.assertEqual(summary["slug"], cs.barrio_slug(summary["name"]))
            self.assertEqual(summary["count"], len(data["trees"]))
            self.assertEqual(data["trees"], self.expected_by_barrio[summary["name"]])
            ids = [tree["id"] for tree in data["trees"]]
            self.assertTrue(seen.isdisjoint(ids), summary["name"])
            seen.update(ids)
        self.assertEqual(seen, set(self.dart_by_id))
        self.assertEqual(len(seen), EXPECTED_TOTAL)
        self.assertEqual(sum(b["count"] for b in self.index["barrios"]), EXPECTED_TOTAL)

    def test_meta_and_stats_are_byte_identical(self):
        self.assertEqual((self.out / "meta.json").read_bytes(), (CENSO_DIR / "meta.json").read_bytes())
        self.assertEqual((self.out / "stats.json").read_bytes(), (CENSO_DIR / "stats.json").read_bytes())

    def test_index_consistency(self):
        idx = self.index
        self.assertEqual(idx["api"], "v1")
        self.assertEqual(idx["version"], self.meta["generado"])
        self.assertEqual(idx["grid"], {"degrees": 0.0025, "formula": "floor(lat/0.0025)_floor(lon/0.0025)"})
        self.assertEqual(len(idx["cells"]), EXPECTED_CELLS)
        self.assertEqual(sum(idx["cells"].values()), EXPECTED_TOTAL)
        self.assertEqual(sum(s["count"] for s in idx["species"]), EXPECTED_IDENTIFIED)
        self.assertEqual(sum(b["count"] for b in idx["barrios"]), EXPECTED_TOTAL)
        self.assertEqual(set(idx["endpoints"]), {"tiles", "species", "barrios", "additions", "openapi"})
        self.assertEqual(idx["counts"]["trees"], self.meta["conteos"]["total"])
        self.assertEqual(idx["counts"]["identified"], self.meta["conteos"]["identificados"])
        self.assertEqual(idx["counts"]["unidentified"], self.meta["conteos"]["sinIdentificar"])
        self.assertEqual(idx["counts"]["species"], self.meta["conteos"]["especies"])

    def test_determinism_and_check_modes(self):
        with tempfile.TemporaryDirectory(prefix="static-api-determinism-") as tmp:
            out_a = Path(tmp) / "a"
            gsa.generate(CENSO_DIR, out_a)
            # A fresh generation must match both the setUpClass generation and the committed copy.
            ok, diffs = gsa.compare_dirs(out_a, self.out)
            self.assertTrue(ok, diffs)
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(gsa.check(CENSO_DIR, COMMITTED_API_DIR), 0)

            drift_dir = Path(tmp) / "drift"
            (drift_dir / "tiles").mkdir(parents=True)
            gsa._write_files(
                {
                    "index.json": (self.out / "index.json").read_bytes(),
                    "tiles/4395_-29913.json": (self.out / "tiles" / "4395_-29913.json").read_bytes(),
                },
                drift_dir,
            )
            (drift_dir / "tiles" / "stale.json").write_text("{}\n", encoding="utf-8")
            ok, diffs = gsa.compare_dirs(out_a, drift_dir)
            self.assertFalse(ok)
            self.assertIn("tiles/stale.json", diffs["extra"])
            (drift_dir / "tiles" / "stale.json").unlink()
            index_path = drift_dir / "index.json"
            index_path.write_bytes(index_path.read_bytes() + b" ")
            ok, diffs = gsa.compare_dirs(out_a, drift_dir)
            self.assertFalse(ok)
            self.assertEqual(diffs["differing"], ["index.json"])
            self.assertIn("missing", diffs)

    def test_staged_replace_removes_stale_files(self):
        with tempfile.TemporaryDirectory(prefix="static-api-replace-") as tmp:
            target = Path(tmp) / "v1"
            (target / "tiles").mkdir(parents=True)
            (target / "tiles" / "stale.json").write_text("{}\n", encoding="utf-8")
            (target / "index.json").write_text("{}\n", encoding="utf-8")
            (target / "old-dir").mkdir()
            (target / "old-dir" / "old.json").write_text("{}", encoding="utf-8")

            gsa.generate(CENSO_DIR, target)

            self.assertFalse((target / "tiles" / "stale.json").exists())
            self.assertFalse((target / "old-dir").exists())
            ok, diffs = gsa.compare_dirs(self.out, target)
            self.assertTrue(ok, diffs)
            siblings = sorted(p.name for p in Path(tmp).iterdir())
            self.assertEqual(siblings, ["v1"])

    def test_summary_and_sizes(self):
        self.assertEqual(self.summary["tiles"], EXPECTED_CELLS)
        self.assertEqual(self.summary["species_files"], EXPECTED_SPECIES)
        self.assertEqual(self.summary["barrios"], EXPECTED_BARRIOS)
        # tiles + species files + barrios + index.json + meta.json + stats.json + species/index.json
        self.assertEqual(
            self.summary["files"], EXPECTED_CELLS + EXPECTED_SPECIES + EXPECTED_BARRIOS + 4
        )
        self.assertEqual(self.summary["index_bytes"], (self.out / "index.json").stat().st_size)
        max_tile_path = Path(self.summary["max_tile"]["path"])
        self.assertEqual(self.summary["max_tile"]["bytes"], (self.out / max_tile_path).stat().st_size)


def make_species(name: str = "Mangifera indica", slug: str = "mangifera_indica", abundance: int = 1) -> dict:
    return {
        "name": name,
        "slug": slug,
        "common": "Mango",
        "family": "Anacardiaceae",
        "form": "Tree",
        "origin": "Exotic",
        "abundance": abundance,
    }


def write_fixture_censo(root: Path, species_entries: list, trees_doc: dict) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "meta.json").write_text(json.dumps({"generado": "2026-01-01"}), encoding="utf-8")
    (root / "stats.json").write_text("{}", encoding="utf-8")
    (root / "species.json").write_text(json.dumps({"species": species_entries}), encoding="utf-8")
    (root / "trees.json").write_text(json.dumps(trees_doc), encoding="utf-8")
    return root


def fixture_trees(
    ids: list,
    sp_names: list,
    sp_indices: list,
    barrio_names: list | None = None,
    barrio_indices: list | None = None,
) -> dict:
    n = len(ids)
    barrio_names = barrio_names or ["BARRIO ABAJO"]
    barrio_indices = barrio_indices or [0] * n
    return {
        "count": n,
        "dict": {
            "sp": sp_names,
            "estado": [""],
            "riesgo": [""],
            "empl": [""],
            "barrio": barrio_names,
        },
        "lat": [10.99] * n,
        "lon": [-74.8] * n,
        "id": ids,
        "sp": sp_indices,
        "h": [10] * n,
        "dbh": [None] * n,
        "trunk": [None] * n,
        "estado": [0] * n,
        "riesgo": [0] * n,
        "empl": [0] * n,
        "barrio": barrio_indices,
    }


def single_tree_doc(tree_id: str, sp_name: str = "Mangifera indica", **extra) -> dict:
    doc = {
        "count": 1,
        "dict": {
            "sp": [sp_name],
            "estado": [""],
            "riesgo": [""],
            "empl": [""],
            "barrio": ["BARRIO ABAJO"],
        },
        "lat": [10.99],
        "lon": [-74.8],
        "id": [tree_id],
        "sp": [0],
        "h": [10],
        "dbh": [None],
        "trunk": [None],
        "estado": [0],
        "riesgo": [0],
        "empl": [0],
        "barrio": [0],
    }
    doc.update(extra)
    return doc


class DecoderTest(unittest.TestCase):
    def test_slugs_and_normalization(self):
        self.assertEqual(cs.slugify("José Antonio Galán"), "jose-antonio-galan")
        self.assertEqual(cs.slugify("  Barrio   Obrero!! "), "barrio-obrero")
        self.assertEqual(cs.barrio_slug(""), "sin_barrio")
        self.assertEqual(cs.barrio_slug("   "), "sin_barrio")
        self.assertEqual(cs.barrio_slug("Sin barrio"), "sin_barrio")
        self.assertEqual(cs.barrio_slug("LA VICTORIA"), "la-victoria")
        self.assertEqual(cs.normalize_estado(""), "Sin dato")
        self.assertEqual(cs.normalize_estado("Sano"), "Sano")
        self.assertEqual(cs.normalize_riesgo(""), "sin_dato")
        self.assertEqual(cs.normalize_riesgo("sin_dato"), "sin_dato")
        self.assertEqual(cs.normalize_empl(""), "Sin dato")
        self.assertEqual(cs.normalize_barrio(""), "Sin barrio")
        self.assertEqual(cs.barrio_slug(cs.normalize_barrio("")), "sin_barrio")

    def test_v2_additive_arrays_decode(self):
        doc = {
            "count": 3,
            "dict": {
                "sp": ["Mangifera indica", "Sin identificar"],
                "estado": ["", "Sano"],
                "riesgo": ["", "severo"],
                "empl": ["", "AN"],
                "barrio": ["", "BARRIO ABAJO"],
                "cn": ["Mango criollo"],
                "family": ["Anacardiaceae"],
                "form": ["Tree"],
                "origin": ["Native", "Unknown"],
                "source": ["aporte_ciudadano", "barrio_abajo_2023", "barranquilla_verde_2026"],
                "submission_id": ["sub_01ABC"],
            },
            "lat": [10.99, 10.988814, 10.97],
            "lon": [-74.8, -74.780664, -74.79],
            "id": ["AP-20261227-000001", "BAQ-0002-1-1", "BV-2-30668"],
            "sp": [0, 1, 0],
            "h": [10.0, 20.1, 8],
            "dbh": [None, 15.9, None],
            "trunk": [None, 1, None],
            "estado": [0, 1, 0],
            "riesgo": [0, 1, 0],
            "empl": [0, 1, 0],
            "barrio": [0, 1, 0],
            "cn": [0, None, None],
            "family": [0, None, None],
            "form": [0, None, None],
            "origin": [0, None, None],
            "source": [0, 1, 2],
            "submission_id": [0, None, None],
        }
        species = {
            "Mangifera indica": {
                "name": "Mangifera indica",
                "common": "Mango",
                "family": "Anacardiaceae",
                "form": "Tree",
                "origin": "Exotic",
            }
        }
        trees = {t["id"]: t for t in cs.decode_public_trees(doc, species)}
        ap = trees["AP-20261227-000001"]
        self.assertEqual(ap["source"], "aporte_ciudadano")
        self.assertEqual(ap["submission_id"], "sub_01ABC")
        self.assertEqual(ap["cn"], "Mango criollo")
        self.assertEqual(ap["origin"], "Native")
        self.assertEqual(ap["estado"], "Sin dato")
        self.assertEqual(ap["riesgo"], "sin_dato")
        self.assertEqual(ap["empl"], "Sin dato")
        self.assertEqual(ap["barrio"], "Sin barrio")

        baq = trees["BAQ-0002-1-1"]
        self.assertEqual(baq["source"], "barrio_abajo_2023")
        self.assertEqual(baq["sp"], "Sin identificar")
        self.assertEqual(baq["cn"], "Sin identificar")
        self.assertIsNone(baq["family"])
        self.assertEqual(baq["form"], "Tree")
        self.assertEqual(baq["origin"], "Unknown")
        self.assertNotIn("submission_id", baq)

        bv = trees["BV-2-30668"]
        self.assertEqual(bv["source"], "barranquilla_verde_2026")
        self.assertEqual(bv["cn"], "Mango")
        self.assertEqual(bv["origin"], "Exotic")
        self.assertNotIn("submission_id", bv)

    def test_unknown_species_rejected(self):
        species = {"Mangifera indica": {"name": "Mangifera indica", "common": "Mango"}}
        doc = single_tree_doc("BAQ-0002-1-1", sp_name="Especie fantasma")
        with self.assertRaisesRegex(ValueError, "Especie desconocida"):
            cs.decode_public_trees(doc, species)

    def test_sin_identificar_is_the_only_missing_species_allowed(self):
        species = {"Mangifera indica": {"name": "Mangifera indica", "common": "Mango"}}
        tree = cs.decode_public_trees(
            single_tree_doc("BAQ-0002-1-1", sp_name="Sin identificar"), species
        )[0]
        self.assertEqual(tree["cn"], "Sin identificar")
        self.assertEqual(tree["origin"], "Unknown")
        with self.assertRaisesRegex(ValueError, "Especie desconocida"):
            cs.decode_public_trees(single_tree_doc("BAQ-0002-1-1", sp_name="sin identificar"), species)

    def test_id_prefix_must_match_source(self):
        species = {"Mangifera indica": {"name": "Mangifera indica", "common": "Mango"}}
        self.assertEqual(cs.source_for("BAQ-0002-1-1"), "barrio_abajo_2023")
        self.assertEqual(cs.source_for("BV-2-30668"), "barranquilla_verde_2026")
        self.assertEqual(cs.source_for("AP-20261227-000001"), "aporte_ciudadano")
        self.assertEqual(cs.source_for("BAQ-0002-1-1", "barrio_abajo_2023"), "barrio_abajo_2023")
        with self.assertRaisesRegex(ValueError, "no coincide"):
            cs.source_for("BAQ-0002-1-1", "barranquilla_verde_2026")
        with self.assertRaises(ValueError):
            cs.source_for("XX-1")
        with self.assertRaisesRegex(ValueError, "source desconocido"):
            cs.source_for("AP-1", "not_a_source")

        doc = single_tree_doc(
            "BAQ-0002-1-1",
            **{
                "dict": {
                    "sp": ["Mangifera indica"],
                    "estado": [""],
                    "riesgo": [""],
                    "empl": [""],
                    "barrio": ["BARRIO ABAJO"],
                    "source": ["barranquilla_verde_2026"],
                },
                "source": [0],
            },
        )
        with self.assertRaisesRegex(ValueError, "no coincide"):
            cs.decode_public_trees(doc, species)

    def test_ap_requires_submission_id_and_base_forbids_it(self):
        species = {"Mangifera indica": {"name": "Mangifera indica", "common": "Mango"}}
        with self.assertRaisesRegex(ValueError, "sin submission_id"):
            cs.decode_public_trees(single_tree_doc("AP-20261227-000001"), species)
        with self.assertRaisesRegex(ValueError, "sin submission_id"):
            cs.decode_public_trees(single_tree_doc("AP-20261227-000001", submission_id=[""]), species)
        with self.assertRaisesRegex(ValueError, "no debe tener submission_id"):
            cs.decode_public_trees(single_tree_doc("BAQ-0002-1-1", submission_id=["sub_01ABC"]), species)
        with self.assertRaisesRegex(ValueError, "no debe tener submission_id"):
            cs.decode_public_trees(single_tree_doc("BV-2-30668", submission_id=["sub_01ABC"]), species)
        ok = cs.decode_public_trees(
            single_tree_doc("AP-20261227-000001", submission_id=["sub_01ABC"]), species
        )
        self.assertEqual(ok[0]["submission_id"], "sub_01ABC")

    def test_duplicate_ids_rejected(self):
        species = {"Mangifera indica": {"name": "Mangifera indica", "common": "Mango"}}
        doc = fixture_trees(
            ["BAQ-0002-1-1", "BAQ-0002-1-1"],
            ["Mangifera indica"],
            [0, 0],
        )
        with self.assertRaisesRegex(ValueError, "ID duplicado"):
            cs.decode_public_trees(doc, species)

    def test_current_snapshot_counts(self):
        snapshot = cs.load_snapshot(CENSO_DIR)
        self.assertEqual(len(snapshot.public_trees), EXPECTED_TOTAL)
        self.assertEqual(len({t["id"] for t in snapshot.public_trees}), EXPECTED_TOTAL)
        sources = {t["source"] for t in snapshot.public_trees}
        self.assertEqual(sources, {"barrio_abajo_2023", "barranquilla_verde_2026"})
        unidentified = [t for t in snapshot.public_trees if t["sp"] == cs.UNIDENTIFIED]
        self.assertEqual(len(unidentified), EXPECTED_UNIDENTIFIED)
        for tree in unidentified:
            self.assertEqual(tree["cn"], "Sin identificar")
            self.assertIsNone(tree["family"])
            self.assertEqual(tree["form"], "Tree")
            self.assertEqual(tree["origin"], "Unknown")
        self.assertEqual(len(snapshot.species_entries), EXPECTED_SPECIES)


class GeneratorSafetyTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="static-api-safety-")
        self.tmp = Path(self._tmp.name)
        self._counter = 0

    def tearDown(self):
        self._tmp.cleanup()

    def assert_build_rejected(self, species_entries, trees_doc, pattern):
        self._counter += 1
        censo = write_fixture_censo(self.tmp / f"censo-{self._counter}", species_entries, trees_doc)
        with self.assertRaisesRegex(ValueError, pattern):
            gsa.build_files(censo)

    def test_slug_validators(self):
        self.assertEqual(gsa.validate_species_slug("mangifera_indica"), "mangifera_indica")
        self.assertEqual(gsa.validate_barrio_slug("la-victoria"), "la-victoria")
        self.assertEqual(gsa.validate_barrio_slug("sin_barrio"), "sin_barrio")
        self.assertEqual(gsa.validate_species_slug("sin_barrio"), "sin_barrio")
        for bad in ("../evil", "a/b", "Bad", "with-hyphen", "", "a..b", "a\\b", "a__b", "_a"):
            with self.assertRaises(ValueError, msg=bad):
                gsa.validate_species_slug(bad)
        for bad in ("../evil", "a/b", "Bad", "la_victoria", "", "a..b", "a\\b", "-a", "a-"):
            with self.assertRaises(ValueError, msg=bad):
                gsa.validate_barrio_slug(bad)

    def test_traversal_or_malformed_species_slug_rejected(self):
        for slug in ("../evil", "a/b", "Mangifera-Indica", "sp ace"):
            with self.subTest(slug=slug):
                self.assert_build_rejected(
                    [make_species(slug=slug)],
                    fixture_trees(["BAQ-1"], ["Mangifera indica"], [0]),
                    "Slug de especie inválido",
                )

    def test_duplicate_species_slug_rejected(self):
        self.assert_build_rejected(
            [make_species("A", "dup_slug"), make_species("B", "dup_slug")],
            fixture_trees(["BAQ-1", "BAQ-2"], ["A", "B"], [0, 1]),
            "Slug de especie duplicado",
        )

    def test_species_slug_sin_barrio_reserved(self):
        self.assert_build_rejected(
            [make_species(slug="sin_barrio")],
            fixture_trees(["BAQ-1"], ["Mangifera indica"], [0]),
            "reservado",
        )

    def test_barrio_species_slug_collision_rejected(self):
        entry = make_species()
        tree = {
            "id": "BAQ-1",
            "lat": 10.99,
            "lon": -74.8,
            "sp": "Mangifera indica",
            "cn": "Mango",
            "family": "Anacardiaceae",
            "form": "Tree",
            "origin": "Exotic",
            "h": 10,
            "dbh": None,
            "trunk": None,
            "estado": "Sin dato",
            "riesgo": "sin_dato",
            "empl": "Sin dato",
            "barrio": "LA VICTORIA",
            "source": "barrio_abajo_2023",
        }
        snapshot = cs.Snapshot(
            version="2026-01-01",
            public_trees=[tree],
            species_entries=[entry],
            species_by_name={"Mangifera indica": entry},
        )
        with self.assertRaisesRegex(ValueError, "colisiona con una especie"):
            gsa._build_barrio_files(snapshot, {"la-victoria"})
        empty_barrio_snapshot = cs.Snapshot(
            version="2026-01-01",
            public_trees=[{**tree, "barrio": "Sin barrio"}],
            species_entries=[entry],
            species_by_name={"Mangifera indica": entry},
        )
        with self.assertRaisesRegex(ValueError, "colisiona con una especie"):
            gsa._build_barrio_files(empty_barrio_snapshot, {"sin_barrio"})

    def test_barrio_duplicate_slug_collision_rejected(self):
        self.assert_build_rejected(
            [make_species(abundance=2)],
            fixture_trees(
                ["BAQ-1", "BAQ-2"],
                ["Mangifera indica"],
                [0, 0],
                ["La Victoria", "LA-VICTORIA"],
                [0, 1],
            ),
            "Colisión de slug de barrio",
        )

    def test_write_files_rejects_path_traversal(self):
        out = self.tmp / "out"
        with self.assertRaisesRegex(ValueError, "Ruta"):
            gsa._write_files({"../evil.json": b"x"}, out)
        self.assertFalse((self.tmp / "evil.json").exists())
        with self.assertRaisesRegex(ValueError, "Ruta"):
            gsa._write_files({"tiles/../../evil.json": b"x"}, out)
        self.assertFalse((self.tmp / "evil.json").exists())

    def test_empty_barrio_uses_sin_barrio_file(self):
        censo = write_fixture_censo(
            self.tmp / "censo-empty",
            [make_species()],
            fixture_trees(["BAQ-1"], ["Mangifera indica"], [0], [""], [0]),
        )
        files = gsa.build_files(censo)
        self.assertIn("barrios/sin_barrio.json", files)
        self.assertNotIn("barrios/sin-barrio.json", files)
        barrio = json.loads(files["barrios/sin_barrio.json"])["barrio"]
        self.assertEqual(barrio, {"name": "Sin barrio", "slug": "sin_barrio", "count": 1})


class ArtifactsTest(unittest.TestCase):
    def test_openapi_is_valid_and_consistent(self):
        spec = _read_json(OPENAPI_PATH)
        self.assertEqual(spec["openapi"], "3.1.0")
        self.assertEqual(spec["servers"], [{"url": "https://arboladoabiertobq.wsalas.com"}])
        required_paths = {
            "/api/openapi.json",
            "/api/v1/index.json",
            "/api/v1/meta.json",
            "/api/v1/stats.json",
            "/api/v1/species/index.json",
            "/api/v1/species/{slug}.json",
            "/api/v1/barrios/{slug}.json",
            "/api/v1/tiles/{cell}.json",
            "/api/v1/health",
            "/api/v1/additions",
            "/api/v1/session",
            "/api/v1/submissions",
            "/api/v1/submissions/{id}",
            "/api/v1/invitations/exchange",
            "/api/v1/admin/invitations",
            "/api/v1/admin/invitations/{id}/revoke",
            "/api/v1/admin/overview",
            "/api/v1/admin/submissions",
            "/api/v1/admin/submissions/{id}",
            "/api/v1/admin/submissions/{id}/approve",
            "/api/v1/admin/submissions/{id}/reject",
            "/api/v1/admin/submissions/{id}/duplicate",
            "/api/v1/admin/events/{submissionId}",
            "/api/v1/admin/export",
            "/api/v1/admin/exports",
            "/api/v1/admin/exports/{id}",
            "/api/v1/admin/exports/{id}/complete",
            "/api/v1/admin/exports/{id}/abandon",
            "/api/v1/admin/keys",
            "/api/v1/admin/keys/{id}/revoke",
            "/api/v1/admin/maintenance/compact",
        }
        self.assertTrue(required_paths.issubset(spec["paths"]), required_paths - set(spec["paths"]))
        self.assertIn("get", spec["paths"]["/api/v1/health"])
        self.assertIn("post", spec["paths"]["/api/v1/submissions"])
        self.assertIn("delete", spec["paths"]["/api/v1/submissions/{id}"])

        components = spec["components"]
        self.assertIn("bearerAuth", components["securitySchemes"])
        self.assertEqual(components["securitySchemes"]["bearerAuth"]["scheme"], "bearer")
        self.assertIn("receiptToken", components["securitySchemes"])
        required_schemas = {
            "Problem", "PublicTree", "SubmissionInput", "SubmissionCreated", "Addition",
            "ApiKey", "ApiKeyCreated", "ExportBatch", "Tile", "SpeciesIndex", "SpeciesFile",
            "BarrioFile", "ApiIndex", "Health", "SubmissionDetail", "SubmissionEvent",
            "InvitationCreateInput", "InvitationCreated", "InvitationSummary", "InvitationList",
            "InvitationExchangeInput", "InvitationExchangeResponse",
            "SessionCreateInput", "SessionResponse", "Overview", "ExportList",
        }
        self.assertTrue(required_schemas.issubset(components["schemas"]))

        submission = components["schemas"]["SubmissionInput"]
        self.assertIn("license_consent", submission["required"])
        self.assertTrue(submission["properties"]["license_consent"]["const"])
        self.assertIn("observation_source", submission["properties"])
        self.assertIn("privacy_consent", submission["properties"]["contributor"]["properties"])
        self.assertFalse(submission["additionalProperties"])

        public_tree = components["schemas"]["PublicTree"]
        for field in ("id", "lat", "lon", "sp", "cn", "family", "form", "origin", "h",
                      "dbh", "trunk", "estado", "riesgo", "empl", "barrio", "source"):
            self.assertIn(field, public_tree["properties"])

        bad_refs = []

        def walk(node):
            if isinstance(node, dict):
                if "$ref" in node:
                    pointer = node["$ref"]
                    self.assertTrue(pointer.startswith("#/"), pointer)
                    current = spec
                    for part in pointer[2:].split("/"):
                        if isinstance(current, dict) and part in current:
                            current = current[part]
                        else:
                            bad_refs.append(pointer)
                            return
                for value in node.values():
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)

        walk(spec)
        self.assertEqual(bad_refs, [])

        for path, operations in spec["paths"].items():
            needed = set(re.findall(r"\{([^}]+)\}", path))
            for method, operation in operations.items():
                declared = {
                    p["name"] for p in operation.get("parameters", []) if p.get("in") == "path"
                }
                self.assertEqual(declared, needed, f"{method.upper()} {path}")

        self.assertEqual(OPENAPI_PATH.read_bytes(), build_openapi.render())

    def test_openapi_contract_alignment(self):
        spec = _read_json(OPENAPI_PATH)
        schemas = spec["components"]["schemas"]
        paths = spec["paths"]

        additions = schemas["AdditionsResponse"]
        self.assertEqual(additions["required"], ["items", "next_cursor"])
        self.assertIn("next_cursor", additions["properties"])
        add_params = {p["name"]: p for p in paths["/api/v1/additions"]["get"]["parameters"]}
        self.assertEqual(add_params["since"]["schema"], {"type": "string", "format": "date-time"})
        self.assertTrue(add_params["since"]["description"].startswith("Cota inferior"))
        self.assertEqual(
            add_params["limit"]["schema"],
            {"type": "integer", "minimum": 1, "maximum": 500, "default": 100},
        )
        self.assertIn("cursor", add_params)
        self.assertIn("opaco", add_params["cursor"]["description"])

        for method in ("get", "delete"):
            operation = paths["/api/v1/submissions/{id}"][method]
            responses = operation["responses"]
            self.assertIn("401", responses)
            self.assertIn("404", responses)
            self.assertIn("insufficient_scope", responses["403"]["description"])
            self.assertIn("not_found", responses["404"]["description"])
            self.assertNotIn("no corresponden al alta", responses.get("403", {}).get("description", ""))
        self.assertIn("invalid_transition", paths["/api/v1/submissions/{id}"]["delete"]["responses"]["409"]["description"])

        admin_detail = paths["/api/v1/admin/submissions/{id}"]["get"]
        detail_params = {p["name"]: p for p in admin_detail["parameters"]}
        self.assertEqual(detail_params["include_contact"]["schema"]["default"], False)
        self.assertIn("include_contact=true", admin_detail["description"])
        self.assertIn("submissions:contact", admin_detail["description"])
        self.assertIn({"bearerAuth": ["moderation:read", "submissions:contact"]}, admin_detail["security"])

        idem_param = next(
            p for p in paths["/api/v1/submissions"]["post"]["parameters"] if p["name"] == "Idempotency-Key"
        )
        self.assertEqual(
            idem_param["schema"]["pattern"],
            r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
        )
        self.assertIn("minúsculas", idem_param["description"])

        submission = schemas["SubmissionInput"]
        self.assertIn("license_consent", submission["required"])
        self.assertTrue(submission["properties"]["license_consent"]["const"])
        self.assertTrue(submission["properties"]["contributor"]["properties"]["privacy_consent"]["const"])
        self.assertEqual(
            submission["if"]["properties"]["contributor"]["anyOf"],
            [{"required": ["name"]}, {"required": ["email"]}],
        )
        self.assertEqual(submission["then"]["properties"]["contributor"]["required"], ["privacy_consent"])

        codes = schemas["Problem"]["properties"]["code"]["enum"]
        for code in (
            "invalid_json", "invalid_cursor", "invalid_api_key", "insufficient_scope", "not_found",
            "invalid_transition", "idempotency_conflict", "no_additions", "export_open",
            "checksum_mismatch", "payload_too_large", "unsupported_media_type", "validation_error",
            "out_of_coverage", "unknown_species", "rate_limited", "daily_cap_reached",
        ):
            self.assertIn(code, codes)
        for stale in ("validation", "unauthorized", "forbidden", "license_required", "not_pending"):
            self.assertNotIn(stale, codes)
        self.assertIn("unsupported_media_type", paths["/api/v1/submissions"]["post"]["responses"]["415"]["description"])

    def test_openapi_invitations_contract(self):
        spec = _read_json(OPENAPI_PATH)
        schemas = spec["components"]["schemas"]
        paths = spec["paths"]

        exchange = paths["/api/v1/invitations/exchange"]["post"]
        self.assertNotIn("security", exchange)
        self.assertEqual(
            exchange["requestBody"]["content"]["application/json"]["schema"],
            {"$ref": "#/components/schemas/InvitationExchangeInput"},
        )
        self.assertEqual(
            exchange["responses"]["201"]["content"]["application/json"]["schema"],
            {"$ref": "#/components/schemas/InvitationExchangeResponse"},
        )
        self.assertIn("not_found", exchange["responses"]["404"]["description"])
        self.assertIn("Retry-After", exchange["responses"]["429"]["headers"])
        self.assertIn("Sin autenticación", exchange["description"])
        self.assertIn("10/hora", exchange["description"])

        create = paths["/api/v1/admin/invitations"]["post"]
        list_op = paths["/api/v1/admin/invitations"]["get"]
        revoke = paths["/api/v1/admin/invitations/{id}/revoke"]["post"]
        for operation in (create, list_op, revoke):
            self.assertIn({"bearerAuth": ["keys:admin"]}, operation["security"])
        self.assertEqual(
            create["requestBody"]["content"]["application/json"]["schema"],
            {"$ref": "#/components/schemas/InvitationCreateInput"},
        )
        self.assertEqual(
            create["responses"]["201"]["content"]["application/json"]["schema"],
            {"$ref": "#/components/schemas/InvitationCreated"},
        )
        self.assertIn("invalid_transition", revoke["responses"]["409"]["description"])
        revoke_param = next(p for p in revoke["parameters"] if p["name"] == "id")
        self.assertEqual(revoke_param["schema"]["pattern"], r"^inv_[A-Za-z0-9]{26}$")

        create_input = schemas["InvitationCreateInput"]
        self.assertFalse(create_input["additionalProperties"])
        self.assertEqual(create_input["required"], ["label"])
        self.assertEqual(create_input["properties"]["expires_in_days"]["minimum"], 1)
        self.assertEqual(create_input["properties"]["expires_in_days"]["maximum"], 30)
        self.assertEqual(create_input["properties"]["expires_in_days"]["default"], 7)
        self.assertEqual(create_input["properties"]["key_valid_days"]["minimum"], 1)
        self.assertEqual(create_input["properties"]["key_valid_days"]["maximum"], 365)
        self.assertEqual(create_input["properties"]["key_valid_days"]["default"], 90)

        created = schemas["InvitationCreated"]
        self.assertIn("token", created["required"])
        self.assertIn("url", created["required"])
        self.assertEqual(created["properties"]["token"]["pattern"], r"^[A-Za-z0-9_-]{43}$")
        summary = schemas["InvitationSummary"]
        for field in ("id", "label", "key_valid_days", "created_by", "created_at", "expires_at",
                      "used_at", "revoked_at", "key_id", "key_expires_at", "status"):
            self.assertIn(field, summary["properties"])
        self.assertNotIn("token", summary["properties"])
        self.assertNotIn("token_hash", summary["properties"])
        self.assertEqual(summary["properties"]["status"]["enum"], ["active", "used", "revoked", "expired"])
        self.assertEqual(schemas["InvitationList"]["properties"]["items"]["items"],
                         {"$ref": "#/components/schemas/InvitationSummary"})

        exchange_input = schemas["InvitationExchangeInput"]
        self.assertFalse(exchange_input["additionalProperties"])
        self.assertEqual(exchange_input["required"], ["token"])
        self.assertEqual(exchange_input["properties"]["token"]["pattern"], r"^[A-Za-z0-9_-]{43}$")
        exchange_response = schemas["InvitationExchangeResponse"]
        self.assertEqual(
            set(exchange_response["required"]),
            {"api_key", "key_id", "label", "tier", "scopes", "created_at", "expires_at"},
        )
        self.assertEqual(exchange_response["properties"]["tier"]["enum"], ["collaborator", "trusted"])
        self.assertEqual(exchange_response["properties"]["scopes"]["maxItems"], 2)

    def test_openapi_sessions_roles_contract(self):
        spec = _read_json(OPENAPI_PATH)
        schemas = spec["components"]["schemas"]
        paths = spec["paths"]
        security_schemes = spec["components"]["securitySchemes"]

        cookie = security_schemes["cookieAuth"]
        self.assertEqual(cookie["type"], "apiKey")
        self.assertEqual(cookie["in"], "cookie")
        self.assertEqual(cookie["name"], "aabq_session")
        self.assertIn("X-Requested-With", cookie["description"])

        session_path = paths["/api/v1/session"]
        self.assertEqual(session_path["post"]["security"], [])
        self.assertEqual(
            session_path["post"]["requestBody"]["content"]["application/json"]["schema"],
            {"$ref": "#/components/schemas/SessionCreateInput"},
        )
        self.assertEqual(
            session_path["post"]["responses"]["201"]["content"]["application/json"]["schema"],
            {"$ref": "#/components/schemas/SessionResponse"},
        )
        self.assertIn("Set-Cookie", session_path["post"]["responses"]["201"]["headers"])
        self.assertEqual(session_path["get"]["security"], [{"cookieAuth": []}])
        self.assertEqual(session_path["delete"]["security"], [{"cookieAuth": []}])
        self.assertIn("invalid_session", session_path["get"]["responses"]["401"]["description"])
        self.assertIn("csrf_failed", session_path["delete"]["responses"]["403"]["description"])
        self.assertIn("Set-Cookie", session_path["delete"]["responses"]["204"]["headers"])

        overview = paths["/api/v1/admin/overview"]["get"]
        self.assertIn({"bearerAuth": ["keys:admin"]}, overview["security"])
        self.assertIn({"cookieAuth": []}, overview["security"])
        self.assertEqual(
            overview["responses"]["200"]["content"]["application/json"]["schema"],
            {"$ref": "#/components/schemas/Overview"},
        )
        exports_list = paths["/api/v1/admin/exports"]["get"]
        self.assertIn({"bearerAuth": ["export:read"]}, exports_list["security"])
        self.assertIn({"cookieAuth": []}, exports_list["security"])
        self.assertEqual(
            exports_list["responses"]["200"]["content"]["application/json"]["schema"],
            {"$ref": "#/components/schemas/ExportList"},
        )
        list_params = {p["name"]: p for p in exports_list["parameters"]}
        self.assertEqual(list_params["limit"]["schema"]["maximum"], 100)
        self.assertEqual(list_params["limit"]["schema"]["default"], 20)
        self.assertIn("cursor", list_params)
        self.assertIn({"cookieAuth": []}, paths["/api/v1/admin/exports"]["post"]["security"])
        self.assertIn({"cookieAuth": []}, paths["/api/v1/admin/keys"]["post"]["security"])
        self.assertIn({"cookieAuth": []}, paths["/api/v1/admin/invitations"]["post"]["security"])
        self.assertIn({"cookieAuth": []}, paths["/api/v1/admin/maintenance/compact"]["post"]["security"])

        session_input = schemas["SessionCreateInput"]
        self.assertFalse(session_input["additionalProperties"])
        self.assertEqual(session_input["required"], ["api_key"])
        session_response = schemas["SessionResponse"]
        self.assertEqual(set(session_response["required"]), {"role", "key_id", "label", "scopes", "expires_at"})
        self.assertEqual(session_response["properties"]["role"]["enum"], ["admin", "reviewer"])

        overview_schema = schemas["Overview"]
        self.assertEqual(set(overview_schema["required"]), {"submissions", "additions", "keys", "invitations", "exports", "daily"})
        self.assertEqual(
            set(overview_schema["properties"]["submissions"]["required"]),
            {"pending", "approved", "rejected", "duplicate", "withdrawn", "total"},
        )
        self.assertEqual(
            set(overview_schema["properties"]["invitations"]["required"]),
            {"pending", "used", "revoked", "expired", "total"},
        )
        self.assertEqual(overview_schema["properties"]["daily"]["properties"]["limit"]["const"], 2000)
        self.assertEqual(schemas["ExportList"]["properties"]["items"]["items"], {"$ref": "#/components/schemas/ExportBatch"})

        inv_summary = schemas["InvitationSummary"]
        self.assertIn("role", inv_summary["required"])
        self.assertEqual(inv_summary["properties"]["role"]["enum"], ["collaborator", "reviewer"])
        inv_created = schemas["InvitationCreated"]
        self.assertIn("role", inv_created["required"])
        self.assertIn("role", inv_created["properties"])
        inv_input = schemas["InvitationCreateInput"]
        self.assertEqual(inv_input["properties"]["role"]["enum"], ["collaborator", "reviewer"])
        self.assertEqual(inv_input["properties"]["role"]["default"], "collaborator")
        self.assertEqual(
            schemas["InvitationExchangeResponse"]["properties"]["tier"]["enum"],
            ["collaborator", "trusted"],
        )

        codes = schemas["Problem"]["properties"]["code"]["enum"]
        self.assertIn("invalid_session", codes)
        self.assertIn("csrf_failed", codes)
        self.assertIn("sessions_deleted", schemas["CompactResult"]["properties"])

    def test_openapi_export_and_compaction_contract(self):
        spec = _read_json(OPENAPI_PATH)
        schemas = spec["components"]["schemas"]
        paths = spec["paths"]

        export_get = paths["/api/v1/admin/export"]["get"]
        batch_param = next(p for p in export_get["parameters"] if p["name"] == "batch")
        self.assertTrue(batch_param["required"])
        ndjson = export_get["responses"]["200"]["content"]["application/x-ndjson"]["schema"]["description"]
        self.assertIn("export_batch", ndjson)
        self.assertIn("addition", ndjson)
        self.assertIn("sha256:", export_get["description"])
        self.assertIn("byte a byte", export_get["description"])
        self.assertIn("invalid_transition", export_get["responses"]["409"]["description"])
        self.assertIn("Lote inexistente", export_get["responses"]["404"]["description"])

        open_create = paths["/api/v1/admin/exports"]["post"]
        limit_param = next(p for p in open_create["parameters"] if p["name"] == "limit")
        self.assertEqual(limit_param["schema"]["maximum"], 1000)
        self.assertEqual(limit_param["schema"]["minimum"], 1)
        self.assertEqual(limit_param["schema"]["default"], 1000)
        self.assertEqual(open_create["responses"]["409"]["description"].count("no_additions"), 1)
        self.assertIn("export_open", open_create["responses"]["409"]["description"])
        self.assertIn("10 acciones de exportación", export_get["description"])
        open_input = schemas["ExportOpenInput"]["properties"]
        self.assertEqual(set(open_input), {"limit"})
        self.assertEqual(open_input["limit"]["maximum"], 1000)
        self.assertEqual(open_input["limit"]["default"], 1000)
        self.assertNotIn("snapshot_version", open_input)

        complete = paths["/api/v1/admin/exports/{id}/complete"]["post"]
        complete_body = schemas["CompleteExportInput"]
        self.assertEqual(set(complete_body["required"]), {"checksum", "snapshot_version"})
        self.assertEqual(set(complete_body["properties"]), {"checksum", "snapshot_version"})
        self.assertEqual(complete_body["properties"]["checksum"]["pattern"], "^sha256:[0-9a-f]{64}$")
        self.assertNotIn("tree_count", complete_body["properties"])
        self.assertIn("checksum_mismatch", complete["responses"]["409"]["description"])
        self.assertIn("idempotente", complete["description"])
        abandon = paths["/api/v1/admin/exports/{id}/abandon"]["post"]
        self.assertIn({"bearerAuth": ["export:write"]}, abandon["security"])
        self.assertIn("invalid_transition", abandon["responses"]["409"]["description"])

        self.assertEqual(schemas["ExportBatchHeader"]["properties"]["type"]["const"], "export_batch")
        self.assertEqual(schemas["ExportAdditionLine"]["properties"]["type"]["const"], "addition")
        self.assertEqual(schemas["ExportAdditionLine"]["properties"]["tree"], {"$ref": "#/components/schemas/Addition"})
        export_batch = schemas["ExportBatch"]
        self.assertIn("checksum", export_batch["required"])
        self.assertEqual(export_batch["properties"]["checksum"]["type"], "string")
        self.assertEqual(export_batch["properties"]["checksum"]["pattern"], "^sha256:[0-9a-f]{64}$")
        self.assertNotIn("null", str(export_batch["properties"]["checksum"]["type"]))

        compact = paths["/api/v1/admin/maintenance/compact"]["post"]
        self.assertIn({"bearerAuth": ["export:write"]}, compact["security"])
        self.assertIn("NUNCA borra `contact_enc`", compact["description"])
        self.assertEqual(schemas["CompactResult"]["properties"]["approved_contacts_deleted"]["const"], 0)
        self.assertEqual(set(schemas["CompactInput"]["properties"]), {"dry_run", "grace_days"})
        grace = schemas["CompactInput"]["properties"]["grace_days"]
        self.assertEqual(grace["default"], 90)
        self.assertEqual(grace["minimum"], 1)
        self.assertEqual(grace["maximum"], 365)

    def test_generated_slugs_match_openapi_patterns(self):
        spec = _read_json(OPENAPI_PATH)
        species_pattern = next(
            p["schema"]["pattern"]
            for p in spec["paths"]["/api/v1/species/{slug}.json"]["get"]["parameters"]
            if p["name"] == "slug"
        )
        barrio_pattern = next(
            p["schema"]["pattern"]
            for p in spec["paths"]["/api/v1/barrios/{slug}.json"]["get"]["parameters"]
            if p["name"] == "slug"
        )
        species_index = _read_json(COMMITTED_API_DIR / "species" / "index.json")
        slugs = [entry["slug"] for entry in species_index["species"]]
        self.assertEqual(len(slugs), EXPECTED_SPECIES)
        for slug in slugs:
            self.assertRegex(slug, species_pattern)
            self.assertEqual(gsa.validate_species_slug(slug), slug)
            self.assertNotEqual(slug, "sin_barrio")
        index = _read_json(COMMITTED_API_DIR / "index.json")
        barrio_slugs = [entry["slug"] for entry in index["barrios"]]
        self.assertEqual(len(barrio_slugs), EXPECTED_BARRIOS)
        for slug in barrio_slugs:
            self.assertRegex(slug, barrio_pattern)
            self.assertEqual(gsa.validate_barrio_slug(slug), slug)
        self.assertIsNone(re.fullmatch(species_pattern, "la-victoria"))
        self.assertIsNone(re.fullmatch(barrio_pattern, "la_victoria"))
        self.assertIsNotNone(re.fullmatch(barrio_pattern, "sin_barrio"))
        self.assertIsNotNone(re.fullmatch(species_pattern, "mangifera_indica"))

    def test_headers_static_api_rules(self):
        text = HEADERS_PATH.read_text(encoding="utf-8")
        blocks = {}
        current = None
        for raw_line in text.splitlines():
            line = raw_line.rstrip()
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            if not line.startswith(" "):
                current = line.strip()
                blocks[current] = {}
            else:
                name, _, value = line.strip().partition(":")
                blocks[current][name.strip().lower()] = value.strip()

        self.assertNotIn("/api/v1/*", blocks)
        self.assertLessEqual(len(blocks), 100)
        static_patterns = [
            "/api/v1/index.json",
            "/api/v1/meta.json",
            "/api/v1/stats.json",
            "/api/v1/tiles/*",
            "/api/v1/species/*",
            "/api/v1/barrios/*",
            "/api/openapi.json",
        ]
        for pattern in static_patterns:
            self.assertIn(pattern, blocks)
            self.assertEqual(
                blocks[pattern]["cache-control"],
                "public, max-age=300, stale-while-revalidate=3600",
            )
            self.assertEqual(blocks[pattern]["access-control-allow-origin"], "*")
        self.assertEqual(blocks["/censo/*"]["access-control-allow-origin"], "*")
        self.assertEqual(blocks["/censo/*"]["cache-control"], "public, max-age=3600, stale-while-revalidate=86400")
        self.assertEqual(blocks["/*"]["strict-transport-security"], "max-age=31536000")
        self.assertEqual(blocks["/*"]["x-content-type-options"], "nosniff")

    def test_aportar_page_csp_headers_sitemap_and_nav(self):
        html = (ROOT / "aportar" / "index.html").read_text(encoding="utf-8")
        self.assertIn('<link rel="canonical" href="https://arboladoabiertobq.wsalas.com/aportar/" />', html)
        self.assertIn('<script type="module" src="/src/aportar.ts"></script>', html)
        self.assertEqual(html.count("<h1"), 1)
        # CSP-compatible: no inline styles/scripts or event handler attributes.
        self.assertNotIn("<style", html.lower())
        self.assertNotIn(" style=", html)
        self.assertNotRegex(html, r"\son[a-z]+\s*=")
        self.assertNotIn("application/ld+json", html.lower())
        # Reject ANY inline <script> block: every script tag must load an external src with no body.
        script_blocks = re.findall(r"<script\b([^>]*)>(.*?)</script>", html, re.S | re.I)
        self.assertEqual(len(script_blocks), 1)
        for attrs, body in script_blocks:
            self.assertIn('src="', attrs)
            self.assertEqual(body.strip(), "")
        self.assertEqual(len(re.findall(r"<script\b", html, re.I)), len(script_blocks))
        for needed_id in (
            'id="api-key"',
            'id="aportar-form"',
            'id="lat"',
            'id="lon"',
            'id="species"',
            'id="species-search"',
            'id="species-listbox"',
            'role="combobox"',
            'role="listbox"',
            'id="duplicate-warning"',
            'id="receipt-panel"',
            'id="status-form"',
            'id="license_consent"',
        ):
            self.assertIn(needed_id, html)
        # Species uses an ARIA combobox, not a native select; no wizard numbering or cards.
        self.assertNotIn('<select id="species"', html)
        self.assertNotIn("aportar-card", html)
        self.assertNotIn("<fieldset", html)
        self.assertNotRegex(html, r"<h2[^>]*>\s*\d+[.)]\s")
        self.assertNotIn("—", html)
        for section_count in ("<h2",):
            self.assertGreaterEqual(html.count(section_count), 7)

        css = (ROOT / "src" / "aportar.css").read_text(encoding="utf-8")
        self.assertIn("max-width: 820px", css)
        self.assertNotIn(".aportar-card", css)
        self.assertIn("font-size: clamp(2.2rem, 4.6vw, 3.5rem)", css)
        self.assertIn("font-size: 24px", css)
        self.assertIn("font-family: var(--sans)", css)
        ts = (ROOT / "src" / "aportar.ts").read_text(encoding="utf-8")
        self.assertIn("@fontsource-variable/fraunces", ts)
        self.assertIn("@fontsource-variable/inter", ts)
        self.assertNotIn("—", ts)
        # Labels and hints avoid duplicating the section headings.
        self.assertIn('<label for="api-key">Clave</label>', html)
        self.assertIn(
            '<label for="species-search">Buscar especie <span class="req" aria-hidden="true">*</span></label>',
            html,
        )
        self.assertIn('placeholder="Nombre común, científico o familia"', html)
        self.assertIn("O elige «Sin identificar».", html)
        self.assertNotIn("Usa el ID y el token de recibo", html)
        self.assertNotIn("'Aporte recibido.'", ts)
        # Invitation helper note, manual code claim, modal dialog and email contact.
        self.assertIn("william@wsalas.com", html)
        self.assertIn('id="key-request-link"', html)
        self.assertRegex(html, r'href="mailto:william@wsalas\.com\?subject=[^"]+&amp;body=[^"]+"')
        self.assertIn('id="invite-code"', html)
        self.assertIn("<details", html)
        self.assertIn('id="invite-code-input"', html)
        self.assertIn('id="invite-code-submit"', html)
        self.assertIn('<dialog id="invite-dialog"', html)
        for needed_id in (
            'id="invite-dialog-title"',
            'id="invite-dialog-message"',
            'id="invite-dialog-data"',
            'id="invite-copy-button"',
            'id="invite-reveal-button"',
            'id="invite-revealed-key"',
            'id="invite-continue-button"',
            'id="invite-close-button"',
        ):
            self.assertIn(needed_id, html)
        self.assertIn('id="invite-reveal-button"', html)
        self.assertIn('aria-pressed="false"', html)
        self.assertIn('id="invite-revealed-key"', html)
        self.assertRegex(
            html,
            r'id="invite-revealed-key"[\s\S]*?type="text"[\s\S]*?readonly',
        )
        self.assertIn('id="api-key"', html)
        self.assertRegex(html, r'id="api-key"[\s\S]*?type="password"')
        self.assertIn("showModal", ts)
        self.assertIn("AbortController", ts)
        self.assertIn("INVITE_TIMEOUT_MS", ts)
        self.assertIn("No se pudo canjear la invitación. Inténtalo de nuevo.", ts)
        self.assertIn("Mostrar clave", ts)
        self.assertIn("invite-revealed-key", ts)
        self.assertIn("history.replaceState", ts)
        self.assertIn("parseInvitationHash", ts)
        self.assertIn("buildKeyRequestMailto", ts)
        self.assertIn("/api/v1/invitations/exchange", ts)
        logic_ts = (ROOT / "src" / "aportar-logic.ts").read_text(encoding="utf-8")
        self.assertIn("william@wsalas.com", logic_ts)
        for legal_page in ("privacidad/index.html", "terminos/index.html"):
            legal_html = (ROOT / legal_page).read_text(encoding="utf-8")
            self.assertIn('href="mailto:william@wsalas.com"', legal_html, legal_page)
            self.assertIn("william@wsalas.com", legal_html, legal_page)
        privacy_html = (ROOT / "privacidad" / "index.html").read_text(encoding="utf-8")
        self.assertIn("portapapeles", privacy_html)
        self.assertIn("1 de enero de 2027", privacy_html)
        self.assertIn("aabq_session", privacy_html)
        api_ops = (ROOT / "docs" / "API_OPERATIONS.md").read_text(encoding="utf-8")
        self.assertNotIn("sin canje de enlace", api_ops)
        self.assertIn("/api/v1/invitations/exchange", api_ops)
        self.assertIn("El canje de invitaciones de un solo uso está implementado", api_ops)
        self.assertNotIn("enlace\n  de invitación de un solo uso", api_ops)
        invite_css = (ROOT / "src" / "aportar.css").read_text(encoding="utf-8")
        self.assertIn(".invite-dialog", invite_css)
        self.assertIn("::backdrop", invite_css)
        self.assertIn(".invite-code", invite_css)

        config_ts = (ROOT / "cloudflare.config.ts").read_text(encoding="utf-8")
        allowlist_block = config_ts.split("runWorkerFirst: [", 1)[1].split("]", 1)[0]
        for entry in (
            "'/api/v1/invitations/exchange'",
            "'/api/v1/session'",
            "'/api/v1/admin/*'",
            "'/login'",
            "'/login/*'",
            "'/review'",
            "'/review/*'",
            "'/admin'",
            "'/admin/*'",
        ):
            self.assertIn(entry, allowlist_block)

        headers_text = HEADERS_PATH.read_text(encoding="utf-8")
        blocks = {}
        current = None
        for raw_line in headers_text.splitlines():
            line = raw_line.rstrip()
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            if not line.startswith(" "):
                current = line.strip()
                blocks[current] = {}
            else:
                name, _, value = line.strip().partition(":")
                blocks[current][name.strip().lower()] = value.strip()
        expected_csp = (
            "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; "
            "img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'"
        )
        self.assertEqual(len(blocks), 31)
        for pattern in ("/aportar/", "/aportar/index.html"):
            self.assertIn(pattern, blocks)
            self.assertEqual(blocks[pattern]["cache-control"], "public, max-age=0, must-revalidate")
            self.assertEqual(blocks[pattern]["content-security-policy"], expected_csp)
        self.assertEqual(blocks["/*"]["strict-transport-security"], "max-age=31536000")
        self.assertIn("geolocation=()", blocks["/*"]["permissions-policy"])

        sitemap = (ROOT / "public" / "sitemap.xml").read_text(encoding="utf-8")
        self.assertRegex(
            sitemap,
            r"<loc>https://arboladoabiertobq\.wsalas\.com/aportar/</loc>\s*<lastmod>2026-12-28</lastmod>",
        )
        for page in ("privacidad", "terminos"):
            self.assertRegex(
                sitemap,
                rf"<loc>https://arboladoabiertobq\.wsalas\.com/{page}/</loc>\s*<lastmod>2027-01-01</lastmod>",
            )
        for path in ("index.html", "privacidad/index.html", "terminos/index.html", "aportar/index.html"):
            text = (ROOT / path).read_text(encoding="utf-8")
            self.assertIn('href="/aportar/"', text, path)
            self.assertIn("data-theme-toggle", text, path)
        vite_config = (ROOT / "vite.config.ts").read_text(encoding="utf-8")
        self.assertIn(
            "aportar: fileURLToPath(new URL('./aportar/index.html', import.meta.url)),",
            vite_config,
        )

    def test_panel_pages_csp_robots_headers_and_access(self):
        panel_csp = (
            "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; "
            "img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
        )
        pages = {
            "login": ("/src/login.ts", "Acceso a paneles"),
            "review": ("/src/review.ts", "Revisión de aportes"),
            "admin": ("/src/admin.ts", "Administración"),
        }
        headers_text = HEADERS_PATH.read_text(encoding="utf-8")
        blocks = {}
        current = None
        for raw_line in headers_text.splitlines():
            line = raw_line.rstrip()
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            if not line.startswith(" "):
                current = line.strip()
                blocks[current] = {}
            else:
                name, _, value = line.strip().partition(":")
                blocks[current][name.strip().lower()] = value.strip()
        self.assertEqual(len(blocks), 31)
        sitemap = (ROOT / "public" / "sitemap.xml").read_text(encoding="utf-8")
        vite_config = (ROOT / "vite.config.ts").read_text(encoding="utf-8")
        for name, (module, title) in pages.items():
            rel = f"{name}/index.html"
            html = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn(f'<script type="module" src="{module}"></script>', html, rel)
            self.assertIn(f"<title>{title} | Arbolado Abierto BAQ</title>", html, rel)
            self.assertIn('<meta name="robots" content="noindex, nofollow" />', html, rel)
            self.assertIn('<meta name="theme-color" content="#ede6d6" />', html, rel)
            self.assertIn('<link rel="icon" href="/favicon.ico" sizes="any" />', html, rel)
            self.assertNotIn('rel="canonical"', html, rel)
            self.assertNotIn('property="og:', html, rel)
            self.assertNotIn('name="twitter:', html, rel)
            self.assertNotIn("panel-header__page", html, rel)
            self.assertNotIn("panel-lede", html, rel)
            self.assertEqual(html.count("<h1"), 1, rel)
            self.assertNotIn("<style", html.lower(), rel)
            self.assertNotIn(" style=", html, rel)
            self.assertNotRegex(html, r"\son[a-z]+\s*=", rel)
            self.assertNotIn("application/ld+json", html.lower(), rel)
            self.assertNotIn("—", html, rel)
            self.assertNotIn("·", html, rel)
            script_blocks = re.findall(r"<script\b([^>]*)>(.*?)</script>", html, re.S | re.I)
            self.assertEqual(len(script_blocks), 1, rel)
            for attrs, body in script_blocks:
                self.assertIn('src="', attrs)
                self.assertEqual(body.strip(), "", rel)
            self.assertEqual(len(re.findall(r"<script\b", html, re.I)), len(script_blocks), rel)
            self.assertIn("data-theme-toggle", html, rel)
            for pattern in (f"/{name}/", f"/{name}/index.html"):
                self.assertIn(pattern, blocks)
                self.assertEqual(blocks[pattern]["cache-control"], "public, max-age=0, must-revalidate")
                self.assertEqual(blocks[pattern]["x-robots-tag"], "noindex, nofollow")
                self.assertEqual(blocks[pattern]["content-security-policy"], panel_csp)
            self.assertNotIn(f"/{name}/</loc>", sitemap)
            self.assertIn(
                f"{name}: fileURLToPath(new URL('./{name}/index.html', import.meta.url)),",
                vite_config,
            )

        robots_txt = (ROOT / "public" / "robots.txt").read_text(encoding="utf-8")
        self.assertIn("Disallow: /login/", robots_txt)
        self.assertIn("Disallow: /review/", robots_txt)
        self.assertIn("Disallow: /admin/", robots_txt)
        self.assertIn("Sitemap: https://arboladoabiertobq.wsalas.com/sitemap.xml", robots_txt)

        login_html = (ROOT / "login" / "index.html").read_text(encoding="utf-8")
        for needed in (
            'id="login-form"',
            'id="login-key"',
            'type="password"',
            'id="login-submit"',
            'Volver al sitio',
            'id="invite-code"',
            '<summary>Tengo un código de invitación</summary>',
            'id="invite-code-input"',
            'id="invite-code-submit"',
            '>Canjear invitación</button>',
            '<dialog id="claim-dialog"',
            'id="claim-revealed-key"',
            'id="claim-reveal-button"',
            'id="claim-copy-button"',
            'id="claim-continue-button"',
            'id="claim-retry-button"',
            'id="claim-close-button"',
            'aria-pressed="false"',
            'william@wsalas.com',
        ):
            self.assertIn(needed, login_html)
        self.assertRegex(login_html, r'id="claim-revealed-key"[\s\S]*?type="text"[\s\S]*?readonly')
        self.assertIn(">Entrar</button>", login_html)
        self.assertIn(">Reintentar sesión</button>", login_html)

        review_html = (ROOT / "review" / "index.html").read_text(encoding="utf-8")
        for needed in (
            'id="session-box"',
            'id="session-label"',
            'id="session-role"',
            'id="logout-button"',
            'id="moderation-root"',
            'id="review-status"',
            '>Salir</button>',
        ):
            self.assertIn(needed, review_html)
        self.assertNotIn("claim-dialog", review_html)
        self.assertNotIn("claim-revealed-key", review_html)
        self.assertNotIn("william@wsalas.com", review_html)

        admin_html = (ROOT / "admin" / "index.html").read_text(encoding="utf-8")
        for needed in (
            'role="tablist"',
            'data-tab="overview"',
            'data-tab="moderation"',
            'data-tab="keys"',
            'data-tab="invitations"',
            'data-tab="exports"',
            'data-tab="maintenance"',
            'id="overview-root"',
            'id="moderation-root"',
            'id="key-form"',
            'id="invitation-form"',
            'id="export-form"',
            'id="compact-form"',
            'id="keys-body"',
            'id="invitations-body"',
            'id="exports-list"',
            '<dialog id="key-dialog"',
            '<dialog id="invite-dialog"',
            'id="key-dialog-revealed"',
            'id="invite-dialog-url"',
            '>Salir</button>',
            '<th scope="col">Etiqueta</th>',
            '<th scope="col">Rol</th>',
            '<th scope="col">Permisos</th>',
            '<th scope="col">Creada</th>',
            '<th scope="col">Vence</th>',
            '<th scope="col">Estado</th>',
            '<th scope="col">Acción</th>',
            'El secreto se muestra una sola vez.',
            'Enlace de un solo uso; el rol decide si abre aportes o revisión.',
            'Solo simulación',
        ):
            self.assertIn(needed, admin_html)
        self.assertRegex(admin_html, r'id="key-dialog-revealed"[\s\S]*?type="text"[\s\S]*?readonly')
        for removed in ('<th scope="col">Tier</th>', '<th scope="col">Scopes</th>', '<th scope="col">Último uso</th>', "<h2>Resumen</h2>", "Gestiona claves, invitaciones", "Solo simulación (dry run)"):
            self.assertNotIn(removed, admin_html)

        common_ts = (ROOT / "src" / "panel-common.ts").read_text(encoding="utf-8")
        for needed in (
            "X-Requested-With",
            "aabq-panel",
            "/api/v1/session",
            "credentials: 'same-origin'",
            "showModal",
            "Retry-After",
            "/login/?next=",
            "downloadNdjson",
        ):
            self.assertIn(needed, common_ts)
        login_ts = (ROOT / "src" / "login.ts").read_text(encoding="utf-8")
        for needed in (
            "/api/v1/session",
            "api_key",
            "resolveNextPath",
            "getSession",
            "parseInvitationHash",
            "normalizeInvitationCode",
            "AbortController",
            "CLAIM_TIMEOUT_MS",
            "history.replaceState",
            "/api/v1/invitations/exchange",
            "createKeyReveal",
            "Reintentando sesión",
            "La clave se creó, pero no se pudo iniciar la sesión. Guárdala e inténtalo de nuevo.",
            "claim-retry-button",
            "invite-code-input",
            "addEventListener('hashchange'",
            "activeClaimToken",
            "processHashClaim",
        ):
            self.assertIn(needed, login_ts)
        review_ts = (ROOT / "src" / "review.ts").read_text(encoding="utf-8")
        for needed in ("initModerationPanel", "getSession", "redirectToLogin"):
            self.assertIn(needed, review_ts)
        for removed in ("parseInvitationHash", "claim-dialog", "createKeyReveal", "invitations/exchange"):
            self.assertNotIn(removed, review_ts)
        moderation_ts = (ROOT / "src" / "moderation-panel.ts").read_text(encoding="utf-8")
        for needed in (
            "/api/v1/admin/submissions",
            "/api/v1/admin/events/",
            "submissions:contact",
            "moderation:write",
            "include_contact=true",
            "findNearbyTrees",
            "formatBarrioLabel",
            "DUPLICATE_WARNING_METERS",
            "Sin árboles cercanos a",
            "listSequence",
            "approve",
            "reject",
            "duplicate",
        ):
            self.assertIn(needed, moderation_ts)
        for removed in ("Selecciona un aporte para ver su detalle, contacto y árboles cercanos.", "No se pudo incluir el contacto."):
            self.assertNotIn(removed, moderation_ts)
        admin_ts = (ROOT / "src" / "admin.ts").read_text(encoding="utf-8")
        for needed in (
            "/api/v1/admin/overview",
            "/api/v1/admin/keys",
            "/api/v1/admin/invitations",
            "/api/v1/admin/exports",
            "/api/v1/admin/export?batch=",
            "/api/v1/admin/maintenance/compact",
            "/review/",
            "/login/",
            "initModerationPanel",
            "createKeyReveal",
            "permissionsLabel",
            "cell-permissions",
            "keysTableWrap.scrollLeft = 0",
            "include_revoked=true",
            "loadExports(true)",
            "dry_run",
            "snapshot_version",
        ):
            self.assertIn(needed, admin_ts)
        logic_ts_panel = (ROOT / "src" / "panel-logic.ts").read_text(encoding="utf-8")
        for needed in ("permissionsLabel", "Moderación", "Contacto", "Exportar", "Claves"):
            self.assertIn(needed, logic_ts_panel)
        key_reveal_ts = (ROOT / "src" / "key-reveal.ts").read_text(encoding="utf-8")
        self.assertIn("Mostrar clave", key_reveal_ts)
        self.assertIn("Copiar clave", key_reveal_ts)
        self.assertIn("clipboard", key_reveal_ts)
        panel_css = (ROOT / "src" / "panel.css").read_text(encoding="utf-8")
        for needed in (
            "@media (max-width: 620px)",
            "@media (max-width: 900px)",
            ".panel-dialog",
            "::backdrop",
            "data-theme='dark'",
            ".invite-code",
            ".panel-section-actions",
            "white-space: nowrap",
            ".mod-detail-pane .mod-back",
            ".data-table td.cell-permissions",
        ):
            self.assertIn(needed, panel_css)
        self.assertNotIn(".panel-header__page", panel_css)
        self.assertNotIn(".panel-lede", panel_css)
        self.assertIn(
            "const fallbackPath = role === 'reviewer' ? '/login/' : '/aportar/';",
            (ROOT / "scripts" / "create_invitation.mjs").read_text(encoding="utf-8"),
        )

        for legal_page in ("privacidad/index.html", "terminos/index.html"):
            legal_html = (ROOT / legal_page).read_text(encoding="utf-8")
            self.assertIn("1 de enero de 2027", legal_html, legal_page)
            self.assertNotIn("28 de diciembre de 2026", legal_html, legal_page)
            self.assertIn("2027-01-01", legal_html, legal_page)
            self.assertIn("aabq_session", legal_html, legal_page)
            self.assertIn("/review/", legal_html, legal_page)
            self.assertIn("/admin/", legal_html, legal_page)
        privacy_html = (ROOT / "privacidad" / "index.html").read_text(encoding="utf-8")
        self.assertIn("submissions:contact", privacy_html)
        legal_doc = (ROOT / "docs" / "LEGAL_PRIVACIDAD_TERMINOS.md").read_text(encoding="utf-8")
        self.assertIn("2027-01-01", legal_doc)
        self.assertIn("aabq_session", legal_doc)
        self.assertIn("sesiones de panel", legal_doc)
        api_ops = (ROOT / "docs" / "API_OPERATIONS.md").read_text(encoding="utf-8")
        self.assertNotIn("están en implementación", api_ops)
        self.assertIn("## Paneles `/review/` y `/admin/`", api_ops)
        for needed in (
            "/login/",
            "#resumen",
            "#claves",
            "#invitaciones",
            "#exportaciones",
            "#mantenimiento",
            "aabq_session",
            "/login/#invitacion=",
            "Reintentar sesión",
            "/login/?next=%2Freview%2F",
            "normalizan",
        ):
            self.assertIn(needed, api_ops)
        self.assertNotIn("/review/#invitacion=", api_ops)
        api_doc = (ROOT / "docs" / "API.md").read_text(encoding="utf-8")
        for needed in ("/login/#invitacion=", "Barras finales", "/login/?next=%2Freview%2F", "Reintentar sesión"):
            self.assertIn(needed, api_doc)
        self.assertNotIn("/review/#invitacion=", api_doc)
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("/login/", readme)
        self.assertIn("/review/", readme)
        self.assertIn("/admin/", readme)

    def test_committed_static_api_files_exist(self):
        self.assertTrue((COMMITTED_API_DIR / "index.json").is_file())
        self.assertTrue((COMMITTED_API_DIR / "tiles" / "4395_-29913.json").is_file())
        self.assertTrue((COMMITTED_API_DIR / "species" / "index.json").is_file())
        self.assertEqual(len(list((COMMITTED_API_DIR / "tiles").glob("*.json"))), EXPECTED_CELLS)


class WorkerCatalogTest(unittest.TestCase):
    def test_committed_catalog_matches_censo_and_openapi(self):
        catalog_path = ROOT / "worker" / "generated" / "census-catalog.json"
        rendered = bwc.render()
        self.assertEqual(catalog_path.read_bytes(), rendered)
        catalog = json.loads(rendered)
        self.assertEqual(len(catalog["species"]), EXPECTED_SPECIES)
        self.assertEqual(catalog["species"][0]["name"], "Adonidia merrillii")
        self.assertEqual(set(catalog["species"][0]), {"name", "slug", "common", "family", "form", "origin"})
        self.assertEqual(sorted(catalog["species"][0]), sorted(["name", "slug", "common", "family", "form", "origin"]))
        self.assertEqual(catalog["enums"]["estado"], ["Sano", "Parcialmente seco", "Seco o muerto"])
        self.assertEqual(catalog["enums"]["riesgo"], ["ninguno", "moderado", "severo"])
        self.assertEqual(catalog["enums"]["form"], ["Tree", "Palm", "Shrub", "Grass"])
        self.assertEqual(catalog["enums"]["observation_source"], ["campo", "foto", "vecino", "otro"])
        self.assertEqual(len(catalog["enums"]["empl"]), 9)
        self.assertIn("SCU - Sistema circulación urbana", catalog["enums"]["empl"])
        self.assertEqual(len(catalog["enums"]["barrio"]), EXPECTED_BARRIOS)
        self.assertIn("BARRIO ABAJO", catalog["enums"]["barrio"])
        self.assertNotIn("", catalog["enums"]["estado"])

        spec = _read_json(OPENAPI_PATH)
        submission = spec["components"]["schemas"]["SubmissionInput"]["properties"]
        self.assertEqual(submission["estado"]["enum"], ["", *catalog["enums"]["estado"]])
        self.assertEqual(submission["riesgo"]["enum"], ["", *catalog["enums"]["riesgo"]])
        self.assertEqual(submission["empl"]["enum"], catalog["enums"]["empl"])
        self.assertEqual(submission["barrio"]["enum"], [*catalog["enums"]["barrio"], "Otro"])


if __name__ == "__main__":
    unittest.main()
