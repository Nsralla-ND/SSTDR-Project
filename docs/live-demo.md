# Reuters Atlas live demo

Use the revised local build. Run `node atlas.cjs verify` before class, then start `node atlas.cjs serve`. Leave the browser open at http://127.0.0.1:8080.

| Time | What to do | What to say |
| --- | --- | --- |
| 7:00–7:35 | Type `co`, then `coc`, then `cocao` in **Keywords**. | “We wait for three characters. Fuzzy matching can still suggest BAHIA COCOA REVIEW when I mistype cocoa.” |
| 7:35–8:35 | Search `oil prices OPEC`, date `last week of March 1987`, place `Persian Gulf`. Leave **Rank by proximity** selected. | “The text matches by words and meaning. Dates and locations add to the score as they get closer.” |
| 8:35–9:15 | Expand **Archive analytics**. Point to the place list and the date chart. | “Top places count articles across the index. The chart counts articles per publication day for this search.” |
| 9:15–10:00 | Open the Salvador example. Switch to **Publication date** and search again. | “Article #1 mentions February 22. It was published February 26, so it drops out when we change the date mode.” |

Keep the mapping and `atlas.cjs` open in separate tabs for code questions. Look for `suggest()`, `ranked()`, `topPlaces()`, and `timeline()`.
