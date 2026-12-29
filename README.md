# Reuters Atlas

Node.js 22+, npm and Elasticsearch 8.19.17. Use a separate local cluster for this revision. The old hosted demo runs a different build.

```sh
docker compose up -d --wait
npm install
node atlas.cjs test
node atlas.cjs index ../corpus
node atlas.cjs verify
node atlas.cjs serve
```

Open http://127.0.0.1:8080. On Windows use npm.cmd if PowerShell blocks npm. Put the 22 extracted Reuters-21578 Distribution 1.0 SGML files in ../corpus, pass their folder as the index argument or omit the argument to download the UCI archive. The first embedding run downloads Xenova/all-MiniLM-L6-v2. npm install creates a new lockfile. The original lockfile does not cover the revised dependencies.

Rebuilding creates a fresh index, checks the count and swaps the reuters-atlas alias. After a successful swap the importer removes only superseded v2 UUID indices that have no remaining aliases. Back up any data you want to retain first.

## Evaluation

Run node evaluate.cjs prepare once per new evaluation directory. An optional second argument after prepare or score selects the directory. The default is evaluation. Preparation never overwrites an existing directory.

Use articles.json to judge the ID-sorted pool for each of the 15 queries in judgments.json. Assign 0 for irrelevant, 1 for partly relevant or 2 for fully relevant to the supplied terms, time and place. Write analysis for at least three failed queries, explaining what differed between A and D and why. Keep the ID keys intact.

For each of the 50 temporal articles, replace gold with an array of manually identified expressions. Use [] only after reviewing an article with no date expressions. Each entry uses the original text and inclusive UTC bounds, for example {"text":"February 22","gte":"1987-02-22T00:00:00.000Z","lte":"1987-02-22T23:59:59.999Z"}. Complete the labels before looking at evidence.json.

Run node evaluate.cjs score to create results.json. Evidence contains the sampled IDs, extraction predictions, country errors, analyzer tokens, rankings, autocomplete checks, daily counts and top places. Transfer actual measurements and failure analyses to the report before submission. The current PDF and slides mark unverified results.

## Sources

- Reuters-21578, Distribution 1.0, D. Lewis, UCI, https://doi.org/10.24432/C52G6M. Research and teaching use only.
- Elasticsearch 8.19 https://www.elastic.co/guide/en/elasticsearch/reference/8.19/
- https://www.npmjs.com/package/chrono-node and https://www.npmjs.com/package/compromise
- https://www.npmjs.com/package/all-the-cities
- https://huggingface.co/Xenova/all-MiniLM-L6-v2 and https://huggingface.co/docs/transformers.js
- QGIS 3.44.15 world_map.gpkg, countries and states_provinces layers, Natural Earth. GDAL simplified display boundaries and computed country centroids. Modern coordinates are approximations for historical places.

Codex assisted with this revision, tests and documentation.
