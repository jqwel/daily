"""Regression checks for rare source spellings and bilingual term alignment."""
import unittest
from unittest.mock import patch

from cover_forms import FOREIGN_INSERT, closing_quote, embedded_only, phrase_patterns, review_context, select, source_spellings, tagged_name
from build_readings import reference_reading
from cyberpunk_subtitles import subtitle_text
from audit_spellings import spellings
from build import MASK, matching_text
from build_lexicon import blocks, matching_terms, trie_for
from verify_lexicon import contains
from sims_cast import compile_names, name_fields


class OrdinalTest(unittest.TestCase):
    def test_attested_names_keep_word_boundaries_and_counts(self):
        names = phrase_patterns(["6th street", "'saka tower", "6th street gang"])
        text = "16th Street. 6th Street Gang! Sixth. 6th {0.Name} Street. 'Saka Tower. 6th Street?"
        forms = source_spellings("cyberpunk-2077",text,"dialogue",names)
        self.assertEqual((forms["6th street"],forms["6th street gang"],forms["'saka tower"]),(2,1,1))

    def test_whole_number_and_ordinal_suffix(self):
        self.assertEqual(list(spellings("99,999,999.9TH? The 41st!")), ["99,999,999.9th", "the", "41st"])
        self.assertTrue(contains("99,999,999.9th?", "99,999,999.9th"))
        self.assertFalse(contains("99,999,999.9th?", "9th"))


class English:
    def predict(self, _):
        return ["__label__en"], [1.0]


class CoverageTests(unittest.TestCase):
    def test_quoted_phrases_and_clipped_speech(self):
        quoted = "you mean 'marred by extreme dysfunction,' then yes"
        clipped = "'You tryna' tell us you saw it? Get outta here!'"
        self.assertIn("marred", [word for group in blocks(matching_text("disco-elysium", quoted)) for word in group])
        self.assertIn("tryna'", matching_text("disco-elysium", clipped))

    def test_action_prompt_and_dialogue_are_separate(self):
        source = "[Inscribe Johnny's initials] Let's do something about that."
        terms = ["johnny's", "initials let's", "let's do"]
        groups = blocks(MASK.sub(";", matching_text("cyberpunk-2077", source)))
        self.assertCountEqual(matching_terms(groups, trie_for(terms)), ["johnny's", "let's do"])

    def test_visible_sims_alternatives_are_separate_source_words(self):
        source = "{0.SimFirstName} {S0.hasn't}{P0.haven't} seen a plush like this in years."
        terms = ["hasn't", "haven't", "hasn't haven't", "simfirstname"]
        groups = blocks(MASK.sub(";", matching_text("the-sims", source)))
        self.assertCountEqual(matching_terms(groups, trie_for(terms)), ["hasn't", "haven't"])

    def test_unnumbered_inventory_variants_do_not_form_cross_branch_phrases(self):
        source = "{S.Cioppino}{P.Cioppinos}"
        terms = ["cioppino", "cioppinos", "cioppino cioppinos"]
        groups = blocks(MASK.sub(";", matching_text("the-sims", source)))
        self.assertCountEqual(matching_terms(groups, trie_for(terms)), terms[:2])
        forms = source_spellings("the-sims", source, "inventory", phrase_patterns(terms))
        self.assertEqual((forms["cioppino"], forms["cioppinos"], forms["cioppino cioppinos"]), (1, 1, 0))

    def test_interruptions_preserve_both_words_and_legacy_dispositions(self):
        self.assertNotIn(["cause", "a", "friend", "was", "robbin"], blocks("'cause a friend was robbin'..."))
        self.assertTrue(contains("'N-n-n-neigh!'", "n-n-n-neigh"))
        self.assertFalse(contains("'cause I said so.", "cause"))
        text = "D-d-don't--n-not sure. Re-reset---now. One-on-one."
        self.assertEqual(list(spellings(text)), ["d-d-don't", "n-not", "sure", "re-reset", "now", "one-on-one"])
        self.assertEqual(blocks(text), [["d-d-don't"], ["n-not", "sure"], ["re-reset"], ["now"], ["one-on-one"]])
        for word in ("d-d-don't", "n-not", "re-reset", "now"):
            self.assertTrue(contains(text, word))
        for fragment in ("d-d-don", "don't", "one-on", "on-one"):
            self.assertFalse(contains(text, fragment))
        forms = source_spellings("cyberpunk-2077", text, "subtitle")
        self.assertEqual(forms["d-d-don't"], 1)
        self.assertEqual(forms["d-d-don"], 1)
        rows = [("dialogue", text, "", "subtitle", False)]
        self.assertEqual(select("cyberpunk-2077", "d-d-don", rows, [0], {}, English()),
                         ("仅见于中断词形内部", None))

    def test_cast_uses_localized_fields_and_preserves_both_name_and_credit(self):
        xml = """<I c="PremadeSimTemplate"><U n="_sim_creation_info"><T n="first_name">0x12</T>
          <V n="last_name" t="specify_last_name"><T n="specify_last_name">0x13</T></V>
          <T n="resource_key">0x14</T></U></I>"""
        fields = name_fields(xml, {"0x00000012":"Baby Ariel", "0x00000013":"Park"})
        self.assertEqual(set(fields), {"given", "family"})
        names = compile_names([("EP06/example.xml", fields)])
        credits = '“One Song” Performed by Baby Ariel Written by Jane Park Published by Example'
        rows = [("0x00000012", "Baby Ariel", "", "EP06", False),
                ("credit", credits, "", "ui", False),
                ("other", "They call this picture Baby Ariel.", "", "ui", False)]
        with patch("cover_forms.names_by_word", return_value=names):
            status, entry = select("the-sims", "baby ariel", rows, range(3), {}, English())
        self.assertIn("另核", status)
        self.assertIn("名字", entry[1])
        self.assertIn("表演署名", entry[1])
        self.assertEqual(set(entry[-1]["refs"]), {"0x00000012","credit"})
        self.assertEqual(entry[-1]["excerptRefs"], ["credit"])
        self.assertEqual(entry[-1]["onlyRefs"], True)

    def test_reaction_requires_a_compatible_chinese_utterance(self):
        rows = [("one","siiiiick!","帅炸了！","social",False),
                ("two","siiiiick!","我生病了！","social",False),
                ("three","siiiiick!","帅炸了！","social",True)]
        _, entry = select("gta-vi","siiiiick",rows,range(3),{},English())
        self.assertEqual(entry[-1]["records"],["one"])
        self.assertEqual(entry[-1]["ipa"],"sɪk")
        self.assertIn("俚语",entry[-1]["register"][0])

    def test_original_name_and_normalized_inventory_key_share_evidence(self):
        fields = {"given": ["id", "Paka’a"]}
        names = compile_names([("EP07/example.xml", fields)])
        with patch("cover_forms.names_by_word", return_value=names):
            self.assertIn("paka'a", source_spellings("the-sims", "Paka’a", "ui"))
            _, entry = select("the-sims", "paka'a", [("id", "Paka’a", "", "ui", False)], [0], {}, English())
        self.assertEqual(entry[0], "Paka’a")
        self.assertEqual(set(entry[-1]["refs"]), {"id"})

    def test_original_forms_survive_without_a_frequency_threshold(self):
        forms = source_spellings("cyberpunk-2077","'Ey, résumé! @My_Handle, #Gibbi, Ph.D. and C++.", "scene")
        for word in ("'ey","résumé","@my_handle","#gibbi","ph.d.","c++"):
            self.assertEqual(forms[word],1,word)
        self.assertEqual(source_spellings("gta-vi","[beatboxes] [beatboxes]", "dialogue")["beatboxes"],2)
        self.assertNotIn("simfirstname",source_spellings("the-sims","{0.SimFirstName} says hi","world"))
        self.assertNotIn("t.t",source_spellings("the-sims","{T.T}","world"))
        art = source_spellings("the-sims","ŴΔŦ€Ř IŞ ŁØV€ ŴΔŦ€Ř IŞ ŁI₣€","ui")
        self.assertEqual(art["water"],2)
        self.assertEqual(art["ŵδŧ€ř"],2)
        quoted = source_spellings("disco-elysium","Looking for 'the real killer'?","scene")
        self.assertNotIn("'the",quoted)
        self.assertNotIn("killer'",quoted)
        self.assertEqual(reference_reading("#4thTimeLucky",{},lambda w: [w]), "hashtag 4th Time Lucky")

    def test_one_bilingual_record_can_support_a_rare_word(self):
        corpus = [("1","It uses a nanotube.","它使用纳米管。","scene",False)]
        state,found = select("disco-elysium","nanotube",corpus,[0],{"nanotube":"n. 纳米管"},English())
        self.assertEqual(review_context(corpus*2,[0,1],"nanotube",None),corpus[0])
        self.assertIn("双语",state)
        self.assertEqual(found[1:3],["纳米管。","1"])
        machine = [(*corpus[0][:-1],True)]
        self.assertIsNone(select("the-sims","nanotube",machine,[0],{"nanotube":"n. 纳米管"},English())[1])

    def test_typed_labels_names_and_clipped_spellings(self):
        rows = [("core/0922/example", "AirMule", "飞骡", "ui", False)]
        status, entry = select("gta-vi", "airmule", rows, [0], {}, English())
        self.assertEqual(status, "同版分类界面名称")
        self.assertIn("飞骡", entry[1])
        self.assertIn("AirMule", entry[-1]["usage"][0])
        rows = [("actor/1", "Mack Torson", "麦克·托森", "说话人及技能", False),
                ("1/2", "Does Torson know this?", "托森知道这事吗？", "conversation", False)]
        self.assertEqual(select("disco-elysium", "torson", rows, [0, 1], {}, English())[1][2], "1/2")
        rows = [("1/3", "She's workin' today.", "她今天要工作。", "conversation", False)]
        result = select("disco-elysium", "workin'", rows, [0], {"workin'": "工作"}, English())[1]
        self.assertIn("working", result[1])
        self.assertEqual(reference_reading("workin'", {"working": ["ˈwɝkɪŋ"]}, None), "ˈwɝkɪn")

    def test_cyberpunk_english_subtitle_attributes(self):
        self.assertEqual(subtitle_text('<kiroshi l="mex" o="Oye" t="Hey" b="Listen. " a="!"/>'), "Listen. Hey!")
        mixed = '<mothertongue l="mex" m="chica" b="Look, " a="! Say <Rich color=\\"blue\\">hola</>."/>'
        self.assertEqual(subtitle_text(mixed), "Look, …! Say ….")
        self.assertEqual(subtitle_text('<mothertongue l="mex" m="Hola" b="" a="!"/>'), "")

    def test_music_credit_keeps_roles_and_rejects_unrelated_uses(self):
        text = '“Mainland” Performed by Cape Lion Written by Martin Wiklund and Carl-Johan Sevedag Publishing and Recording by arrangement with Hidden Track Music'
        rows = [("key", text, "", "Sims", False)]
        self.assertIn("carl-johan sevedag", source_spellings("the-sims", text, "Sims"))
        result = select("the-sims", "wiklund", rows, [0], {}, English())[1]
        self.assertIn("创作署名「Martin Wiklund」", result[1])
        self.assertEqual(result[-1]["origin"], "excerpt")
        self.assertNotIn("Hidden", result[3])
        rows.append(("other", "Choose Wiklund here.", "", "Sims", False))
        self.assertIsNone(select("the-sims", "wiklund", rows, [0, 1], {}, English())[1])
        aliases = '“Demo” Performed by A Band Written by Jane Kay p/k/a Sky, Dan Jones Published by: Another Company'
        forms = source_spellings("the-sims", aliases, "Sims")
        self.assertIn("jane kay", forms)
        self.assertNotIn("jane kay p", forms)
        self.assertIn("sky", forms)
        self.assertNotIn("another company", forms)
        credits = '“A Song” Written by Lee, Kim, and Jane Park pka Sky Copyright Control Recording courtesy of A Label'
        forms = source_spellings("the-sims", credits, "Sims")
        self.assertIn("jane park", forms)
        self.assertIn("sky", forms)
        self.assertNotIn("and jane park", forms)
        self.assertNotIn("sky copyright control", forms)
        repeated = '“Test” Performed by Jane Park Written by Jane Park Copyright Control'
        self.assertEqual(source_spellings("the-sims", repeated, "Sims")["jane park"], 2)

    def test_song_title_is_checked_against_nonmusic_contexts(self):
        for literal in ("9-5", "remember that night?", "record high, record low", "fwoob!"):
            credit = f'“{literal}” Performed by Jane Park'
            patterns = phrase_patterns(set(), {literal})
            self.assertEqual(source_spellings("the-sims", credit, "Sims", patterns)[literal], 1)
        title = "under the moon"
        credits = '“Under the Moon” Performed by Jane Park Written by Ann Lane'
        patterns = phrase_patterns({title})
        rows = [("song", credits, "", "Sims", False)]
        self.assertEqual(source_spellings("the-sims", credits, "Sims", patterns)[title], 1)
        entry = select("the-sims", title, rows, [0], {}, English())[1]
        self.assertIn("曲名《Under the Moon》", entry[1])
        self.assertIn("Jane Park", entry[-1]["usage"][0])
        rows.append(("garden", "Sit under the moon.", "", "Sims", False))
        _, title_entry = select("the-sims", title, rows, [0, 1], {}, English())
        self.assertTrue(title_entry[-1]["onlyRefs"])
        self.assertEqual(set(title_entry[-1]["refs"]), {"song"})
        rows.append(("park", "Walk through Jane Park.", "", "Sims", False))
        _, artist = select("the-sims", "jane park", rows, [0, 2], {}, English())
        self.assertTrue(artist[-1]["onlyRefs"])
        self.assertEqual(set(artist[-1]["refs"]), {"song"})

    def test_legacy_foreign_fragment_retains_its_disposition(self):
        raw = '<mothertongue l="mex" m="chica" b="Come here, " a="!"/>'
        rows = [("subtitle", raw, "", "foreign", False)]
        self.assertEqual(select("cyberpunk-2077", "chica", rows, [0], {}, English()), (FOREIGN_INSERT, None))
        self.assertEqual(subtitle_text(raw), "Come here, …!")

    def test_legal_quotation_is_distinct_from_clipped_spelling(self):
        legal = "The software is provided ``AS IS'' by its authors."
        self.assertEqual(closing_quote(legal, "is'"), "``AS IS''")
        self.assertIsNone(closing_quote("She's workin' now.", "workin'"))
        state, entry = select("the-sims", "is'", [("key", legal, "", "ui", False)], [0], {}, English())
        self.assertEqual(state, "闭引号被误作词尾撇号")
        self.assertIsNone(entry)

    def test_reviewed_phrase_does_not_hide_an_independent_elision(self):
        game = "disco-elysium"
        word = "'ere"
        quoted = "She called it 'ere long'."
        with patch("cover_forms.reviewed_phrases_by_record", return_value={"name": ["ere long"]}):
            def disposition(key, sentence):
                return embedded_only(game, word, [(key, sentence, "", "dialogue", False)], [0])

            self.assertIn("开引号", disposition("name", quoted))
            self.assertIsNone(disposition("another", quoted))
            self.assertIsNone(disposition("name", quoted + " Come 'ere!"))

    def test_engine_controls_do_not_become_english_words(self):
        rows = [("one", "~sl:0:1.86~Wait here.", "等一下。", "dialogue", False)]
        self.assertEqual(select("gta-vi", "sl", rows, [0], {}, English())[0], "仅见于资源标记内部")
        rows = [("actor/1", "Door, Room #1", "一号房的门", "说话人及技能", False)]
        self.assertIsNotNone(select("disco-elysium", "door, room #1", rows, [0], {}, English())[1])

    def test_labels_and_foreign_fragments_keep_provenance(self):
        label = [("actor/61", "Mack Torson", "麦克·托森", "说话人及技能", False)]
        forms = source_spellings("disco-elysium",label[0][1],label[0][3])
        self.assertEqual(forms["mack torson"],1)
        self.assertEqual(source_spellings("gta-vi","@__Only-Once__","social")["@__only-once__"],1)
        state, name = select("disco-elysium","mack torson",label,[0],{},English())
        self.assertEqual(state,"同版对白标签")
        self.assertEqual(name[2],"actor/61")
        label = [("id","@OnlyOnce","@OnlyOnce","social",False)]
        result = tagged_name("@onlyonce",label,[0],English())
        self.assertEqual(result[2],"id")
        self.assertIn("@OnlyOnce",result[-1]["usage"][0])
        self.assertIsNone(select("gta-vi","cafecito",[],[],{},English())[1])
        foreign = [("p","[pl_pl] robisz","","subtitle", False)]
        self.assertEqual(select("cyberpunk-2077","robisz",foreign,[0],{},English())[0],"原文均标为非英语")
        ambiguous = [("s","Please look here #cat #dog","看看这里 #猫 #狗","social",False)]
        self.assertIsNone(tagged_name("#dog",ambiguous,[0],English()))


if __name__ == "__main__":
    unittest.main()
