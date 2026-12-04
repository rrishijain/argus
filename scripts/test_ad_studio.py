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
        self.assertEqual(len({a["angle"] for a in ads}), 4)  # four different angles
        for a in ads:
            self.assertEqual(set(a["prompts"]), {"1:1", "9:16"})  # post + story
            for ar, p in a["prompts"].items():
                self.assertNotRegex(p, r"#[0-9a-fA-F]{3,6}\b")
                self.assertIn(f"'{a['headline']}'", p)
                self.assertIn("reference photo is the mentor", p)  # Rishi's face
                self.assertIn("RISHI JAIN", p)
                self.assertIn("APPLY NOW", p)
            self.assertIn("safe middle area", a["prompts"]["9:16"])  # story CTA stays in the safe area (R9)
            self.assertNotIn("safe middle area", a["prompts"]["1:1"])
            self.assertNotIn("{", a["primary_text"])

    def test_old_brand_seed_is_kept_aside_and_replaced(self):
        p = self.vault / "system/ad-studio/brand.json"
        p.parent.mkdir(parents=True)
        p.write_text(json.dumps({"review": True, "angles": [{"key": "old"}]}))
        b = st.load_brand(self.vault)
        self.assertEqual(b["version"], st.BRAND_VERSION)
        self.assertTrue((p.parent / "brand.v1.json").exists())
        self.assertEqual(b["model"], "nano-banana-pro")

    def test_reference_prefers_on_form_lead_gen_then_name_order(self):
        sets = [
            {"id": "5", "name": "T1 Cities - Static", "destination_type": "WEBSITE", "optimization_goal": "OFFSITE_CONVERSIONS",
             "effective_status": "ACTIVE", "campaign": {"name": "DS_50%_Offer"}},
            {"id": "3", "name": "Adv+ - Videos", "destination_type": "ON_AD", "optimization_goal": "LEAD_GENERATION",
             "effective_status": "PAUSED", "campaign": {"name": "VME - LG - Online - Testing"}},
            {"id": "4", "name": "Adv+ - Statics", "destination_type": "ON_AD", "optimization_goal": "QUALITY_LEAD",
             "effective_status": "PAUSED", "campaign": {"name": "VME - LG - Online - Testing"}},
            {"id": "9", "name": "Reach", "destination_type": "ON_AD", "optimization_goal": "LEAD_GENERATION",
             "effective_status": "ACTIVE", "campaign": {"name": "Unrelated"}},
        ]
        ranked = st.rank_adsets(sets, ["DS4M", "Static", "VME - LG - Online"])
        self.assertEqual([s["id"] for s in ranked], ["4", "3", "5"])  # unmatched "9" is dropped

    def test_brand_account_wins_over_generic_meta_account(self):
        _, acct = st.meta_env({"META_AD_ACCOUNT_ID": "111"}, {"meta_account": "act_381390356801519"})
        self.assertEqual(acct, "act_381390356801519")
        _, acct = st.meta_env({"AD_STUDIO_AD_ACCOUNT_ID": "222"}, {"meta_account": "act_381390356801519"})
        self.assertEqual(acct, "act_222")

    def test_proof_angle_needs_a_proof_claim(self):
        ads = st.plan_ads({**st.DEFAULT_BRAND, "proof": ""}, 6, seed=2)
        self.assertNotIn("proof", [a["angle"] for a in ads])

    def _spy(self):
        posts = []
        real_post = st.Graph.post

        def spy(self_, path, **fields):
            posts.append((path, fields))
            return real_post(self_, path, **fields)
        return posts, spy

    def test_generate_pushes_each_ad_into_argus_campaign_paused(self):
        posts, spy = self._spy()
        with mock.patch.object(st.Graph, "post", spy):
            self.assertEqual(st.task_generate(self.vault, "batch00001", 4, ""), 0)
        m = self.manifest()
        self.assertEqual(m["status"], "ready")
        self.assertTrue(all(a["story"] == f"ad-{a['n']}-story.png" for a in m["ads"]))
        self.assertTrue(all((a.get("meta") or {}).get("status") == "in_meta" for a in m["ads"]))
        meta = m["meta"]
        self.assertEqual(meta["status"], "done")
        self.assertEqual(len(meta["ads"]), 4)
        self.assertEqual(meta["names"]["campaign"], "ARGUS Creatives")
        # the ad set is a PAUSED copy of the reference; every ad is PAUSED; no new campaign per batch
        copies = [f for p_, f in posts if p_.endswith("/copies")]
        self.assertEqual(len(copies), 1)
        self.assertEqual(copies[0]["status_option"], "PAUSED")
        self.assertFalse([p_ for p_, _ in posts if p_.endswith("campaigns")])
        ad_statuses = [f.get("status") for p_, f in posts if p_.endswith("/ads")]
        self.assertEqual(len(ad_statuses), 4)
        self.assertTrue(all(s_ == "PAUSED" for s_ in ad_statuses))
        self.assertIn("selected_adset_ids=", meta["url"])

    def test_manual_push_when_auto_push_is_off(self):
        bp = self.vault / "system/ad-studio/brand.json"
        st.load_brand(self.vault)  # seed
        b = json.loads(bp.read_text()); b["auto_push_to_meta"] = False; bp.write_text(json.dumps(b))
        self.assertEqual(st.task_generate(self.vault, "batch00001", 2, ""), 0)
        self.assertIsNone(self.manifest()["meta"])
        posts, spy = self._spy()
        with mock.patch.object(st.Graph, "post", spy):
            self.assertEqual(st.task_publish(self.vault, "batch00001", plan_only=False), 0)
        meta = self.manifest()["meta"]
        self.assertEqual(meta["status"], "done")
        self.assertEqual(len(meta["ads"]), 2)
        self.assertTrue(all(f.get("status") == "PAUSED" for p_, f in posts if p_.endswith("/ads")))

    def test_plan_writes_nothing_to_meta(self):
        bp = self.vault / "system/ad-studio/brand.json"
        st.load_brand(self.vault)
        b = json.loads(bp.read_text()); b["auto_push_to_meta"] = False; bp.write_text(json.dumps(b))
        st.task_generate(self.vault, "batch00001", 2, "")
        with mock.patch.object(st.Graph, "post", side_effect=AssertionError("posted in plan mode")):
            self.assertEqual(st.task_publish(self.vault, "batch00001", plan_only=True), 0)
        self.assertEqual(self.manifest()["meta"]["status"], "planned")

    def test_missing_token_fails_cleanly_without_mock(self):
        bp = self.vault / "system/ad-studio/brand.json"
        st.load_brand(self.vault)
        b = json.loads(bp.read_text()); b["auto_push_to_meta"] = False; bp.write_text(json.dumps(b))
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
