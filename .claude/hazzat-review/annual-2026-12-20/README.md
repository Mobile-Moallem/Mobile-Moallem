# Annual: Hazzat + Coptic word sync report (2026-12-20)

Everything here is a **ready-to-paste list**. Nothing was saved to staging or live: automatic timings should be heard first, and saving needs you signed in. To apply one, open the hymn → Edit hymn → Timing → **Paste timings** → choose *Hazzat pieces* (or *Coptic words*), paste the contents of `<slug>.hazzat-paste.json` (or `words/<slug>.coptic-words-paste.json`), Apply, listen, then Complete.

`<slug>.cues.json` has, for every mark: its glyphs, the time, how it was found, and a flag where a human should check. Every list passed `check_cues.py` with the site's own tokenizer (0 errors). "Warnings" are marks lit under 0.15 s or gaps over 8 s.

## How the Hazzat times were made
1. Recording: exactly what the site plays (uploaded file or Tasbeha link), hashed in each cues file. Data: live site read 2026-12-20 (drafts from the 2026-10-15 backup, since drafts aren't public).
2. **Hand-tapped times are kept exactly.** Most untimed marks are the pieces the site created when it began splitting Hazzat groups after dots.
3. New: the Coptic syllables written in the Hazzat were aligned to the recording with the speech model (MMS). On hymns with hand-tapped times, the heard syllable starts landed within 0.3 s of the hand taps 57-67% of the time (Ten Ouosht 57%, Creed 64%, Deacon Response 67%). They place marks in hymns with no times, and flag hand-tapped times that look more than 1 s off.
4. Marks with no syllable of their own (held notes inside a melisma) are spaced by note count between their neighbours, then moved to a loudness rise within 0.2 s. On held-out hand taps this beat plain spacing only slightly, so these are estimates: they're flagged in the cues file, and the follow-along will look right only roughly at those spots.

## Hazzat synced (19 hymns)
| Hymn | Marks | Kept hand-tapped | Placed by heard syllable | Estimated between neighbours | Estimated past the end | Saved times flagged (>1 s off) | Checker | Files (`<slug>.*`) | Note |
|---|---|---|---|---|---|---|---|---|---|
| Deacon Response for the Litany for the Oblations (Vespers) | 130 | 116 | 0 | 14 | 0 | 3 | 0 errors, 0 warnings, 10 review flags | `deacon-response-for-the-litany-for-the-oblations` |  |
| The Creed (Vespers) | 45 | 40 | 0 | 5 | 0 | 0 | 0 errors, 0 warnings, 3 review flags | `the-creed` |  |
| Arise O Children of the Light (Ten Theno) (Midnight Psalmody) | 223 | 186 | 0 | 37 | 0 | 5 | 0 errors, 7 warnings, 37 review flags | `arise-o-children-of-the-light-ten-theno` |  |
| Explanation (Lobsh) of the 1st Canticle (Khen Oushot) (Midnight Psalmody) | 534 | 433 | 0 | 101 | 0 | 0 | 0 errors, 1 warnings, 85 review flags | `explanation-lobsh-of-the-1st-canticle-khen-oushot-annual` |  |
| Explanation (Lobsh) of the 2nd Canticle (Midnight Psalmody) | 677 | 593 | 0 | 84 | 0 | 0 | 0 errors, 0 warnings, 57 review flags | `explanation-lobsh-of-the-2nd-canticle-annual` |  |
| 3rd Canticle (Midnight Psalmody) | 183 | 150 | 0 | 33 | 0 | 0 | 0 errors, 2 warnings, 30 review flags | `3rd-canticle-annual` | Annual had no Hazzat times; used the Kiahk copy's 150 hand-tapped times (same recording and notation), then filled the rest. |
| Tenen (Midnight Psalmody) | 677 | 557 | 0 | 120 | 0 | 0 | 0 errors, 3 warnings, 90 review flags | `tenen` |  |
| We Follow You (Tenoueh Ensok) (Midnight Psalmody) | 193 | 155 | 0 | 38 | 0 | 2 | 0 errors, 0 warnings, 33 review flags | `we-follow-you-tenoueh-ensok-annual` |  |
| And Whenever We (Leepon) (Midnight Psalmody) | 296 | 222 | 0 | 74 | 0 | 9 | 0 errors, 0 warnings, 68 review flags | `leepon` |  |
| Hail to You Mary (Shere ne Maria) (Midnight Psalmody) | 196 | 169 | 0 | 27 | 0 | 1 | 0 errors, 0 warnings, 21 review flags | `shere-ne-maria-annual` |  |
| You are Called (Semouti) (Midnight Psalmody) | 475 | 349 | 0 | 126 | 0 | 0 | 0 errors, 0 warnings, 101 review flags | `semouti` |  |
| They Likened the Archpriest (Aven Piarshierevs) (Midnight Psalmody) | 181 | 132 | 0 | 35 | 14 | 0 | 0 errors, 1 warnings, 46 review flags | `teoi-enhikanos` | Notation has 145 groups but only 133 saved times (same problem as Apetjeek); last 14 marks estimated. Needs a listen and probably a re-sync of the end. |
| Litany for the Oblations (Matins) | 133 | 14 | 66 | 33 | 20 | 0 | 0 errors, 1 warnings, 40 review flags | `litany-for-the-oblations` | FIRST PASS: only 23 saved times, several out of order. 66 marks placed by heard syllables. Listen before using. |
| The Hymn of Blessing (Ten Ouosht) (Liturgy of the Word) | 98 | 73 | 0 | 25 | 0 | 0 | 0 errors, 0 warnings, 18 review flags | `the-hymn-of-blessing-ten-ouosht` |  |
| Shere Maria (Liturgy of the Word) | 444 | 410 | 0 | 34 | 0 | 0 | 0 errors, 4 warnings, 31 review flags | `shere-maria` |  |
| Apinav Shopi (Liturgy of the Word) | 406 | 305 | 0 | 101 | 0 | 0 | 0 errors, 0 warnings, 62 review flags | `apinav-shopi` |  |
| The Hymn of the Censer (Tai Shouri) (Liturgy of the Word) | 113 | 100 | 0 | 13 | 0 | 1 | 0 errors, 2 warnings, 12 review flags | `the-hymn-of-the-censer-tai-shouri-annual` |  |
| Hymn of the Intercessions (Liturgy of the Word) | 53 | 0 | 11 | 37 | 5 | 0 | 0 errors, 1 warnings, 27 review flags | `hymn-of-the-intercessions` | FIRST PASS: no saved times. 11 marks placed by heard syllables, the rest estimated. Listen before using. |
| Apetjeek Evol (Liturgy of the Word) | 623 | 525 | 0 | 47 | 51 | 0 | 0 errors, 3 warnings, 90 review flags | `apetjeek-evol` | Notation has 574 groups but only 527 saved times, so saved times may sit on the wrong marks after an edited spot; marks 572-622 are only estimated. Needs a real re-sync of the tail. |

## Skipped, with reason
- **Psalm 116 (Ni Ethnos Teero) (Vespers Psalmody)**: Already fully timed on the live site (488 of 488 marks). Nothing to do.
- **Al El Qorban (Liturgy of the Word)**: Hazzat text is Arabic (only 4 Coptic syllables), and only 7 marks have times. It can't be auto-synced; it needs hand-tapping in the editor.

## Has Hazzat but no recording on the site, so skipped (17)
- Introduction to the Doxologies (Vespers) [draft]
- Amen.  Lord Have Mercy (Vespers)
- Introduction to the Doxologies (Matins)
- Procession of the Lamb (Alleluia Fai Pe Piehoou) (Liturgy of the Word)
- Saved Amen (Sotis) (Liturgy of the Word)
- Acts Response (Liturgy of the Word) [draft]
- 2nd Praxis Response (Tote Alithos) (Liturgy of the Word)
- Aspasmos Adam (Rejoice O Mary) (Liturgy of St. Basil)
- Greet One Another (Liturgy of St. Basil)
- Aspasmos Watos (O Lord) (Liturgy of St. Basil)
- Penishti (Liturgy of St. Basil)
- According to Your Mercy (Kata to Eleos) (Liturgy of St. Gregory)
- For Your People (Peklaos Ghar) (Liturgy of St. Gregory)
- Loose, Remit, and Forgive (Vol Evol) (Liturgy of St. Gregory)
- Response for Introduction to the Fraction (Liturgy of St. Gregory)
- Psalm 150 (Distribution)
- The Bread of Life (Distribution)

## No Hazzat notation, so nothing to sync for Hazzat (57)
- 4th Canticle (Vespers Psalmody)
- Gospel Response (Vespers) [draft]
- 1st Canticle (Midnight Psalmody)
- 2nd Canticle (Midnight Psalmody)
- Greek Psali Batos for the Three Saintly Children (Arepsalin) (Midnight Psalmody)
- Seven Times Everyday (Shashf Ensop) (Midnight Psalmody)
- 4th Canticle (Midnight Psalmody)
- End of Service Hymn (Midnight Psalmody)
- Conclusion of the Adam Theotokias (Matins Psalmody)
- Gospel Response (Matins)
- Lord Have Mercy (Keriye Eleyson) (Liturgy of the Word)
- Pray for these Holy and Precious Gifts (Liturgy of the Word)
- Doxa Patri (Liturgy of the Word)
- Trisagion (Agios) (Liturgy of the Word)
- Gospel Response (Liturgy of the Word) [draft]
- Amen Amen Amen Ton Thanaton (Liturgy of St. Basil)
- Penishti (Great) (Liturgy of St. Basil)
- As it Was (Osberein) (Liturgy of St. Basil)
- One is the All Holy Father (Liturgy of St. Basil)
- Through the Intercessions (Liturgy of St. Gregory)
- End of Service Hymn (Distribution)
- Introduction to the Doxologies (Doxologies)
- The Matins Doxology for the Virgin (Doxologies)
- Doxology for Archangel Gabriel (Doxologies)
- Doxology for Archangels Michael and Gabriel (Doxologies)
- Doxology for All the Heavenly Beings (Doxologies)
- Doxology for Jonah the Prophet (Doxologies)
- Doxology for the Apostles (Doxologies)
- Another Doxology for the Apostles (Doxologies)
- Doxology for St. John the Evangelist (Doxologies)
- Doxology for St. Stephen (Doxologies)
- Doxology for St. Mark the Evangelist (Doxologies)
- Another Doxology for St. Mark the Evangelist (Doxologies)
- Doxology for St. Mary Magdalene (Doxologies)
- Doxology for St. George (Doxologies)
- Another Doxology for St. George (Doxologies)
- Doxology for St. Philopater Mercurius (Doxologies)
- Doxology for St. Mena (Doxologies)
- Doxology for St. Maurice (Doxologies)
- Doxology for St. Demiana (Doxologies)
- Doxology for St. Barbara and St. Juliana (Doxologies)
- Doxology for St. Anthony (Doxologies)
- Doxology for St. Paul the Hermit (Doxologies)
- Doxology for St. Anthony and St. Paul (Doxologies)
- Doxology for St. Macarius of Alexandria (Doxologies)
- Doxology for St. Maximus and St. Dometius (Doxologies)
- Doxology for the Strong Abba Moses (Doxologies)
- Doxology for St. John Kame (Doxologies)
- Doxology for St. Mary of Egypt (Doxologies)
- Doxology for Pope Kyrillos (Doxologies)
- Doxology for St. Habib Girgis (Doxologies)
- Doxology for St. Mikhail El-Behirey (Doxologies)
- The Conclusion of the Doxologies (Doxologies)
- Evol Hiten (midnight-psalmody-4) [draft]
- Morning Doxology (Matins Psalmody) [draft]
- The Adam Sunday Psali (midnight-psalmody-4) [draft]
- Nim Ghar (midnight-psalmody-4) [draft]

### Coptic words (separate *Coptic words* timings, played with the hymn's Coptic recording)
Scores = share of words whose first sound the speech model hears right at the word's start (the hymn-word-alignment skill's check).

**New lists (in `words/`, paste with Edit hymn → Paste timings → Coptic words):**
| Hymn | Words | Saved score | New score | Words moved | Method |
|---|---|---|---|---|---|
| Doxa Patri (Liturgy of the Word) | 17 | 86% | 93% | 8 | sure fixes only |
| Greek Psali Batos for the Three Saintly Children (Midnight Psalmody) | 373 | 66% | 84% | 187 | long-hymn method (line-aware alignment) |
| 3rd Canticle (Midnight Psalmody) | 459 | 67% | 74% | 225 | long-hymn method; many words move, listen first |

**Checked, already good, kept as they are:** 1st Canticle (89%, 1 word would move), 2nd Canticle (65%; best new list only 67%, not worth 22 moved words), 4th Canticle in Vespers and Midnight Psalmody (89%), Explanation (Lobsh) of the 1st Canticle (67%; new lists scored lower), Seven Times Everyday / Shashf Ensop (72%), Arise O Children of the Light / Ten Theno (92%).

**Can't sync words, no Coptic recording on the site:** Ten Ouosht, Tai Shouri, Shere Maria, Apetjeek Evol, Tenoueh Ensok, Shere ne Maria, Semouti, Teoi Enhikanos (Aven Piarshierevs), Morning Doxology, Nim Ghar. They have Coptic text, but the words view only plays a Coptic recording. Their Hazzat view already lights the syllables from the Hazzat times.

**Not checked:** The Adam Sunday Psali (draft, not visible from outside the editor; the backup has 230 of 231 words timed). Deacon Response has a Coptic recording but no Coptic text.
