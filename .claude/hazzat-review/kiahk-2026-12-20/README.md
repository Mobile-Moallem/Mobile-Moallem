# Kiahk: Hazzat + Coptic word sync report (2026-12-20)

Everything here is a **ready-to-paste list**. Nothing was saved to staging or live: automatic timings should be heard first, and saving needs you signed in. To apply one, open the hymn → Edit hymn → Timing → **Paste timings** → choose *Hazzat pieces* (or *Coptic words*), paste the contents of `<slug>.hazzat-paste.json` (or `words/<slug>.coptic-words-paste.json`), Apply, listen, then Complete.

`<slug>.cues.json` has, for every mark: its glyphs, the time, how it was found, and a flag where a human should check. Every list passed `check_cues.py` with the site's own tokenizer (0 errors). "Warnings" are marks lit under 0.15 s or gaps over 8 s.

## How the Hazzat times were made
1. Recording: exactly what the site plays (uploaded file or Tasbeha link), hashed in each cues file. Data: live site read 2026-12-20 (drafts from the 2026-10-15 backup, since drafts aren't public).
2. **Hand-tapped times are kept exactly.** Most untimed marks are the pieces the site created when it began splitting Hazzat groups after dots.
3. New: the Coptic syllables written in the Hazzat were aligned to the recording with the speech model (MMS). On hymns with hand-tapped times, the heard syllable starts landed within 0.3 s of the hand taps 57-67% of the time (Ten Ouosht 57%, Creed 64%, Deacon Response 67%). They place marks in hymns with no times, and flag hand-tapped times that look more than 1 s off.
4. Marks with no syllable of their own (held notes inside a melisma) are spaced by note count between their neighbours, then moved to a loudness rise within 0.2 s. On held-out hand taps this beat plain spacing only slightly, so these are estimates: they're flagged in the cues file, and the follow-along will look right only roughly at those spots.

## Hazzat synced (12 hymns)
| Hymn | Marks | Kept hand-tapped | Placed by heard syllable | Estimated between neighbours | Estimated past the end | Saved times flagged (>1 s off) | Checker | Files (`<slug>.*`) | Note |
|---|---|---|---|---|---|---|---|---|---|
| Introduction to the Doxologies (Vespers & Matins) | 102 | 99 | 0 | 3 | 0 | 0 | 0 errors, 0 warnings, 3 review flags | `introduction-to-the-doxologies-kiahk` |  |
| Arise O Children of the Light (Ten Theno) (Midnight Psalmody) | 223 | 186 | 0 | 37 | 0 | 5 | 0 errors, 7 warnings, 37 review flags | `arise-o-children-of-the-light-ten-theno` |  |
| Explanation (Lobsh) of the 1st Canticle (Khen Oushot) (Midnight Psalmody) | 534 | 433 | 0 | 101 | 0 | 0 | 0 errors, 1 warnings, 85 review flags | `explanation-lobsh-of-the-1st-canticle-khen-oushot-annual` |  |
| 3rd Canticle (Midnight Psalmody) | 183 | 150 | 0 | 33 | 0 | 0 | 0 errors, 2 warnings, 30 review flags | `3rd-canticle-annual` | Same recording, notation and saved times as Annual. |
| Tenen (Midnight Psalmody) | 677 | 557 | 0 | 120 | 0 | 0 | 0 errors, 3 warnings, 90 review flags | `tenen` |  |
| And Whenever We (Leepon) (Midnight Psalmody) | 296 | 222 | 0 | 74 | 0 | 9 | 0 errors, 0 warnings, 68 review flags | `leepon` |  |
| Hail to You Mary (Shere ne Maria) (Midnight Psalmody) | 196 | 169 | 0 | 27 | 0 | 1 | 0 errors, 0 warnings, 21 review flags | `shere-ne-maria-annual` |  |
| You are Called (Semouti) (Midnight Psalmody) | 475 | 349 | 0 | 126 | 0 | 0 | 0 errors, 0 warnings, 101 review flags | `semouti` |  |
| They Likened the Archpriest (Aven Piarshierevs) (Midnight Psalmody) | 181 | 132 | 0 | 35 | 14 | 0 | 0 errors, 1 warnings, 46 review flags | `teoi-enhikanos` | Kiahk had 34 saved times; Annual's 133 (same recording and notation) were used instead. |
| The Hymn of the Censer (Tai Shouri) (Liturgy) | 113 | 100 | 0 | 13 | 0 | 1 | 0 errors, 2 warnings, 12 review flags | `the-hymn-of-the-censer-tai-shouri-annual` | Kiahk draft had no times; same recording bytes and notation as Annual, so Annual's hand-tapped times were reused. |
| Second Sunday's Psalm (Psalm 45:10-11) (Liturgy) | 142 | 0 | 63 | 78 | 1 | 0 | 0 errors, 10 warnings, 71 review flags | `second-sundays-psalm-psalm-4510-11` | FIRST PASS: no saved times. 63 marks placed by heard syllables, the rest estimated. Listen before using. |
| Psalm 150 (Liturgy) | 485 | 484 | 0 | 1 | 0 | 0 | 0 errors, 2 warnings, 1 review flags | `psalm-150-kiahk` | Already timed on live except 1 mark; filled that one. |

## Skipped, with reason
- **Verses of the Cymbals (Vespers & Matins)**: Hazzat text is English, with no Coptic syllables to align, and no marks have times. Needs hand-tapping (check the recording matches the English notation).

## Has Hazzat but no recording on the site, so skipped (18)
- Explanation (Lobsh) of the 2nd Canticle (Midnight Psalmody)
- Saved Amen (Sotis) (Liturgy)
- Intercessions (Liturgy)
- Acts Response (1st and 3rd Sunday) (Liturgy)
- Acts Response (2nd Sunday) (Liturgy)
- Acts Response (4th Sunday) (Liturgy)
- First Sunday's Psalm (Psalm 102:13,16) (Liturgy)
- Third Sunday's Psalm (Psalm 85:10-11) (Liturgy)
- Fourth Sunday's Psalm (Psalm 80:1-3) (Liturgy)
- Aspasmos Adam (1st Sunday) (Liturgy)
- Aspasmos Adam (2nd Sunday) (Liturgy)
- Aspasmos Adam (3rd Sunday) (Liturgy)
- Aspasmos Adam (4th Sunday) (Liturgy)
- First Aspasmos Watos (Liturgy)
- Second Aspasmos Watos (Liturgy)
- Third Aspasmos Watos (Liturgy)
- Je Efesmarouwt (Liturgy)
- It is Truly Worthy (Efemepsha Ghar) (Liturgy)

## No Hazzat notation, so nothing to sync for Hazzat (13)
- First Doxology (Vespers & Matins)
- Second Doxology (Vespers & Matins)
- Third Doxology (Vespers & Matins)
- Fourth Doxology (Vespers & Matins)
- Fifth Doxology (Vespers & Matins)
- Sixth Doxology (Vespers & Matins)
- Gospel Response (1st and 2nd Sunday) (Vespers & Matins)
- Gospel Response (3rd and 4th Sunday) (Vespers & Matins) [draft]
- End of Service Hymn (Vespers & Matins) [draft]
- End of Service Hymn (Midnight Psalmody)
- Gospel Response (1st and 2nd Sunday) (Liturgy)
- Gospel Response (3rd and 4th Sunday) (Liturgy)
- End of Service Hymn (Liturgy)

### Coptic words
**New lists (in `words/`):**
| Hymn | Words | Saved score | New score | Change |
|---|---|---|---|---|
| Verses of the Cymbals (Vespers & Matins) | 16 | 67% | 73% | 9 words moved |
| Gospel Response, 1st and 2nd Sunday | 45 | 75% | 80% | 26 words moved |
| Gospel Response, 3rd and 4th Sunday (Liturgy) | 49 | 18 of 49 timed | n/a | keeps the 18 saved, fills the 31 untimed words by spacing; listen first |

**Checked, already good, kept:** Arise O Children of the Light (92%), 3rd Canticle (71%; new list 74% but moves many words), Explanation (Lobsh) of the 1st Canticle (same as Annual, kept).
**Not re-checked:** First to Sixth Doxology. The word-alignment skill notes Kiahk Doxologies already score 80-89%, so they're left alone.
**Can't sync words, no Coptic recording:** Tenen, Leepon, Shere ne Maria, Semouti, Aven Piarshierevs.
**Not checked (drafts, not visible from outside the editor):** Gospel Response 3rd/4th Sunday (Vespers & Matins copy), Introduction to the Doxologies, Tai Shouri.
