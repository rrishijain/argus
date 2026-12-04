import json
import os
import pathlib
import tempfile
import unittest
from unittest import mock

import ad_studio as st


class AdStudioTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.vault = pathlib.Path(self.tmp.name)
        self.env = mock.patch.dict(os.environ, {"AD_STUDIO_MOCK": "1", "AD_STUDIO_META_ENV": "/nonexistent"})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def manifest(self, batch="batch00001"):
        return json.loads((self.vault / "system/ad-studio/batches" / batch / "manifest.json").read_text())

    def test_prompts_never_carry_hex_codes_and_quote_the_headline(self):
        ads = st.plan_ads(st.DEFAULT_BRAND, 4, seed=1)
        self.assertEqual(len({a["style"] for a in ads}), 4)
        for a in ads:
            self.assertNotRegex(a["prompt"], r"#[0-9a-fA-F]{3,6}\b")
            self.assertIn(f'"{a["headline"]}"', a["prompt"])
            self.assertNotIn("{", a["primary_text"])

    def test_proof_angle_needs_a_proof_claim(self):
        ads = st.plan_ads({**st.DEFAULT_BRAND, "proof": ""}, 6, seed=2)
        self.assertNotIn("proof", [a["angle"] for a in ads])

    def test_generate_then_publish_all_paused(self):
        self.assertEqual(st.task_generate(self.vault, "batch00001", 4, ""), 0)
        m = self.manifest()
        self.assertEqual(m["status"], "ready")
        self.assertTrue(all(a["status"] == "ready" for a in m["ads"]))
        self.assertTrue((self.vault / "system/ad-studio/brand.json").exists())

        posts = []
        real_post = st.Graph.post

        def spy(self_, path, **fields):
            posts.append((path, fields))
            return real_post(self_, path, **fields)

        with mock.patch.object(st.Graph, "post", spy):
            self.assertEqual(st.task_publish(self.vault, "batch00001", plan_only=False), 0)
        meta = self.manifest()["meta"]
        self.assertEqual(meta["status"], "done")
        self.assertEqual(len(meta["ads"]), 4)
        statuses = [f.get("status") for p, f in posts if p.endswith(("campaigns", "adsets", "/ads"))]
        self.assertTrue(statuses and all(s == "PAUSED" for s in statuses))
        self.assertIn("selected_campaign_ids=", meta["url"])

    def test_plan_writes_nothing_to_meta(self):
        st.task_generate(self.vault, "batch00001", 2, "")
        with mock.patch.object(st.Graph, "post", side_effect=AssertionError("posted in plan mode")):
            self.assertEqual(st.task_publish(self.vault, "batch00001", plan_only=True), 0)
        self.assertEqual(self.manifest()["meta"]["status"], "planned")

    def test_missing_token_fails_cleanly_without_mock(self):
        st.task_generate(self.vault, "batch00001", 1, "")
        with mock.patch.dict(os.environ, {"AD_STUDIO_MOCK": "0", "META_ADS_SYSTEM_USER_TOKEN": "", "META_ACCESS_TOKEN": ""}), \
                mock.patch.object(st, "env_chain", return_value={}):
            self.assertEqual(st.task_publish(self.vault, "batch00001", plan_only=False), 1)
        meta = self.manifest()["meta"]
        self.assertEqual(meta["status"], "failed")
        self.assertIn("META_ADS_SYSTEM_USER_TOKEN", meta["error"])

    def test_tokens_are_redacted(self):
        self.assertNotIn("EAAB", st.redact("bad token EAABsecretsecretsecret123 here"))
        self.assertIn("access_token=<token>", st.redact("x?access_token=abc123&y=1"))

    def test_bad_batch_id_rejected(self):
        with self.assertRaises(SystemExit):
            st.batch_dir(self.vault, "../../etc")


if __name__ == "__main__":
    unittest.main()
