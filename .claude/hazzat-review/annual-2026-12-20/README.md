# Annual Hazzat + word sync: tracking (started 2026-12-20)

Source of hymn data: the repo's site backup (`live-backup/`, captured 2026-10-15). This session could
not reach mobilemoallem.com, staging, media.tasbeha.org or the word-alignment model download
(network allowlist), so nothing here was checked against the live hymns, nothing was played in the
site player, and **nothing was saved to staging or live**.

Files per hymn: `<slug>.cues.json` (one entry per Hazzat mark: token, time, how it was found, flag)
and `<slug>.hazzat-paste.json` (the list for Edit hymn → Paste timings → *Hazzat pieces*).
Every list was run through `check_cues.py` with the site's own tokenizer (0 errors).

## How the times were made (offline, partial)
- Saved times are kept exactly (they were hand-tapped per space-separated Hazzat group).
- Marks with no time (mostly the pieces created when the site began splitting groups after dots)
  get an estimate: spaced by note count between their saved neighbours, then moved to a loudness
  onset if one lies within 0.2 s. On held-out saved times this beat plain spacing only slightly
  (Shere Maria 48% → 52% within 0.3 s; Creed 46% → 54%; Psalm 116 43% → 44%; Ten Ouosht no gain).
- "interp" = no onset found, spaced by note count. "extrapolated" = after the last saved time.
- This is a gap fill, **not** a full re-sync. Pitch/onset snapping of the saved times themselves
  scored worse than the saved times, so they were left alone.

## A. Gap-filled from the uploaded recording (need a listen before pasting)
| Hymn | Marks | Kept saved | Onset fill | Spaced fill | Extrapolated | Checker |
|---|---|---|---|---|---|---|
| The Hymn of Blessing (Ten Ouosht) | 98 | 73 | 7 | 18 | 0 | 0 err |
| The Creed | 45 | 40 | 2 | 3 | 0 | 0 err |
| Deacon Response for the Litany for the Oblations | 130 | 116 | 7 | 7 | 0 | 0 err |
| Psalm 116 (Ni Ethnos Teero) | 488 | 383 | 29 | 75 | 1 | 0 err, 1 long gap |
| Shere Maria | 444 | 410 | 3 | 31 | 0 | 0 err, 2 short-lit, 2 long gaps |
| Apinav Shopi | 406 | 305 | 39 | 62 | 0 | 0 err |
| The Hymn of the Censer (Tai Shouri) | 113 | 100 | 2 | 11 | 0 | 0 err, 2 short-lit |
| Apetjeek Evol | 623 | 525 | 8 | 39 | **51** | 0 err, 3 long gaps. Notation grew after timing (574 groups vs 527 times): marks 572-622 need a real sync |

## B. Uploaded recording, but too few saved times to fill: need a full sync (not done)
- 3rd Canticle: 183 marks, 0 saved
- Hymn of the Intercessions: 53 marks, 0 saved (draft)
- Litany for the Oblations: 133 marks, 23 saved, several out of order (draft)
- Al El Qorban: 190 marks, 7 saved (draft; recording clipped 7-536 s)

## C. Recording is on Tasbeha (media.tasbeha.org blocked here): not done
Arise O Children of the Light (Ten Theno) · Explanation (Lobsh) of the 1st Canticle ·
Explanation (Lobsh) of the 2nd Canticle · Tenen · We Follow You (Tenoueh Ensok) ·
And Whenever We (Leepon) · Hail to You Mary (Shere ne Maria) · You are Called (Semouti) ·
They Likened the Archpriest (Aven Piarshierevs)

## D. Skipped: Hazzat but no recording on the site
Introduction to the Doxologies (Vespers, Matins) · Amen. Lord Have Mercy · Procession of the Lamb ·
Saved Amen (Sotis) · Acts Response · 2nd Praxis Response (Tote Alithos) · Aspasmos Adam ·
Greet One Another · Aspasmos Watos · Penishti · According to Your Mercy (Kata to Eleos) ·
For Your People (Peklaos Ghar) · Loose, Remit, and Forgive (Vol Evol) ·
Response for Introduction to the Fraction · Psalm 150 · The Bread of Life

## E. No Hazzat notation (only words can be synced)
Words sync (Coptic, forced alignment) needs the alignment model, blocked here. Candidates with a
Coptic recording: Doxa Patri, The Adam Sunday Psali, Greek Psali Batos (uploaded); 1st, 2nd and
4th Canticles (Tasbeha). Deacon Response and 3rd Canticle also have a separate Coptic recording.
Everything else in Annual (Doxologies, Gospel Responses, Trisagion, etc.) has no Hazzat and no
recording.

## Words for hymns in A
The Hazzat timings already light the Coptic syllables in the Hazzat view. The separate
*Coptic words* timings only play with a Coptic recording, and none of the hymns in A except
Deacon Response has one, so no word lists were made for them.

## Where this left off
Next: with network access, re-read each hymn from the live site (notation and recording may have
changed since 2026-10-15), re-run the fills against it, do sections B and C, then the word sync in E.
