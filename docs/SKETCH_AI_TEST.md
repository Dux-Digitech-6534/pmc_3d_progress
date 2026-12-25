# Sketch to 3D: which AI reads a sketch best

Tested 24 December 2026 with the free-tier Gemini key of the test site, through the same code the app uses
(`ai._read_with_gemini`, same prompt and schema). Four made-up sketches with known sizes:
A = clean drawing (3 rooms), B = hand sketch in feet (pump house), C = hand sketch of a G+1 house, D = hand sketch of a compound wall.
The three hand sketches use a handwriting font on a tilted, shaded page; real site photos can be harder to read.

Score out of 100: rooms 35, doors / windows 30, heights and member sizes 25, 3D builds without errors 10
(D: spacings 35, sizes 45, kind 10, builds 10). Average of the four sketches; one reading each, two of B and C where run twice.

| Model | A | B | C | D | Average | Answered | Usual time |
|---|---|---|---|---|---|---|---|
| Gemini 3.6 Flash | 100 | 100 | 100 | 100 | 99.9 | 6 of 6 | 20 s to 3.5 min |
| Gemini 3.5 Flash (answered by 3.6 Flash) | 100 | 100 | 99 | 100 | 99.6 | 6 of 6 | 22 to 39 s |
| Gemini Helium | 100 | 97 | 100 | 100 | 99.2 | 6 of 6 | 43 s to 3.7 min |
| Gemini 4 Hydrogen | 100 | 97 | 97 | 100 | 98.6 | 4 of 6 | 8 s to 4 min |
| Gemini 3.1 Flash-Lite | 98 | 86 | 81 | 100 | 91.4 | 4 of 4 | 4 to 7 s |
| Gemini 3.8 Flash | 99 | 100 | 99 | - | 99.1 (3 sketches) | 3 of 5 | 4 to 6.5 min |
| Gemini 3.7 Flash (answered by 3.8 Flash) | 98 | 98 | 100 | 100 | 98.7 | 4 of 5 | 4 to 6.5 min |
| Gemini 3.5 Flash-Lite | 70 | - | - | - | dropped | 1 of 1 | 9 s |

- **Corrected 25 December 2026:** Google has retired 3.5 Flash and 3.7 Flash and answers their requests with 3.6 Flash and 3.8 Flash
  (`modelVersion` in every saved answer). Those rows are more readings of the same AI, not separate AIs. 3.5 Flash was taken off the page;
  to compare two AIs use 3.6 Flash and Helium. So 3.6 Flash answered 12 of 12 requests here.
- The free tier gave 20 requests a day for 3.6 Flash (seen on 25 December); it opens again at midnight Pacific time (1:30 pm in India in winter).
- Not usable with this key. Paid only: Gemini 3.1 Pro Preview, Gemini 4 Carbon, Gemini 4 Neon. Closed to new users: Gemini 2.5 Pro, 2.5 Flash, 4 Argon.
- Not tested: Claude (no API key in PMC Settings) and OpenAI (not supported by the app).
- The three AIs on the page are too close to rank for certain on this few readings.
- On the free tier Google may use the uploaded drawings to improve its products.
- Gemini 3.8 / 3.7 Flash are not offered on the page: they read well but took 4 to 6.5 minutes on the day of the test. A reading ends with an error after 4.5 minutes.
- The page is shown only on a site with `"pmc_sketch_to_3d": 1` in its site_config.json.
