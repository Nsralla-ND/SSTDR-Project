# Reuters Atlas live demo

Use this walkthrough for the last three minutes of the 10-minute presentation.

## Before class

1. Start Elasticsearch and build the index using the [README](../README.md).
2. Run `node atlas.cjs verify`. Expect `Live Elasticsearch checks passed on 21,578 articles.`
3. Run `node atlas.cjs serve` and open [the search page](http://127.0.0.1:8080) in a browser tab.

## During the presentation

| Time | Action | What to point out |
| --- | --- | --- |
| 7:00–8:05 | Click **Try the New York example** and open the extraction details for #26. | The query uses a keyword, a publication date, a place name and a 25 km radius. Show how the result exposes place sources and coordinates. |
| 8:05–9:25 | Search `cocoa` with place `Salvador`, date `1987-02-22` and all three radius fields blank. Run it in **Dates mentioned in the article**, then switch to **Publication date** and search again. | Article #1 belongs in the first search. Its text describes a February 22 event, and its publication date is February 26. |
| 9:25–10:00 | Show the verification result in the terminal. | The count checks the corpus rebuild. The five known-answer cases check specific inclusions and exclusions. |

If the browser is unavailable during the demo, use `node atlas.cjs verify` and the two scenarios on the final slide. The [New York screenshot](new-york-demo.png) shows the first result from the live run.
