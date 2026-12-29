# Reuters Atlas

Yousef, Saed, and Nsralla

Reuters Atlas searches Reuters-21578 by keyword, date, and place. This version adds title suggestions, meaning-based search, a map of the most-mentioned places, and a daily article chart.

**[Open the live demo](https://reuters-atlas-production.up.railway.app/?example=new-york)**. It opens with the New York debt search.

## Run from the raw SGML files

Install Node.js 22+ and Docker with Compose. From this branch's repository root:

```sh
docker compose up -d --wait
npm ci
node atlas.cjs test
node atlas.cjs index ../corpus
node atlas.cjs verify
node atlas.cjs serve
```

Put `reut2-000.sgm` through `reut2-021.sgm` directly in `../corpus`, or pass the path to an extracted folder or the original `.tar.gz` archive. Running `node atlas.cjs index` without a path downloads the archive from UCI. The first run also downloads the MiniLM model, then computes embeddings for the full collection. Allow time for this step before class.

Open [Reuters Atlas](http://127.0.0.1:8080). On PowerShell, use `npm.cmd ci` if script execution blocks `npm ci`. If you already have the older version's Elasticsearch node running, use a separate instance on another port and set `ELASTICSEARCH_URL` to that instance before running any command. The app defaults to port 8080, and `PORT` can override it.

The importer checks all 21,578 IDs, builds a fresh index from [elasticsearch-index.json](elasticsearch-index.json), and moves the search alias after verifying the document count. It then retires the superseded v2 index when that index has no other aliases.

## Try the revised demo

- Type `coc` or `cocao` in **Keywords** to see headline suggestions.
- Search `oil prices OPEC` with `last week of March 1987` and `Persian Gulf`. Keep **Rank by proximity** selected to let dates and places influence the order.
- Expand **Archive analytics** for the top places and daily chart. The top-places list describes the whole index. The timeline follows the submitted filters.
- Click **Try the Salvador example** and change the date mode to see the difference between a date in an article and its publication date.

You can run these examples on Railway or on your local build.

## Evaluation

```sh
node evaluate.cjs prepare
node evaluate.cjs score
```

Run `prepare` against the fully rebuilt v2 index. It samples 500 articles for country extraction, sets aside 50 for hand annotation, and pools the top 20 results from each of four rankers for 15 queries.

Open `evaluation/judgments.json` and use `evaluation/articles.json` to read the pooled hits. For each query, grade every pooled article as 0 (irrelevant), 1 (partly relevant), or 2 (fully relevant). Write what went wrong in at least three queries. For each temporal article, enter the exact source phrase and its inclusive normalized UTC date range. Enter an empty list only after reviewing an article with no temporal expressions. Save your work before opening the automated predictions in `evidence.json`.

Run `score` after the team finishes the labels. It checks for incomplete judgments and writes the metrics to `results.json`. An optional second argument specifies a different evaluation folder. The report identifies which measurements still need team review.

## Submission files

- [Project report](docs/Reuters-Atlas-Report.pdf)
- [Presentation slides](docs/Reuters-Atlas-Presentation.pptx)
- [Live demo walkthrough](docs/live-demo.md)

## Sources

- [Reuters-21578, Distribution 1.0, D. Lewis, UCI](https://doi.org/10.24432/C52G6M), for research and teaching.
- [Chrono](https://www.npmjs.com/package/chrono-node), [Compromise](https://www.npmjs.com/package/compromise), and [all-the-cities](https://www.npmjs.com/package/all-the-cities).
- [Xenova/all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2) with [Transformers.js](https://huggingface.co/docs/transformers.js).
- Map outlines and country centroids use Natural Earth data from QGIS. Historical country labels use modern approximations.

We used Codex to assist with code, tests, and documentation. See the report for the disclosure and contribution breakdown.
