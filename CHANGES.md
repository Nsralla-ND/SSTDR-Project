# Reuters Atlas revision

The baseline was GitHub archive 05d105b8e9a9d0a7d27e9f5e133fd0ed145caa45. The original archive remains unchanged. In the local revision repository, use git diff fb89926 HEAD for the exact changes and git log --oneline for the checkpoints. The distribution ZIP contains the revised files without the Git database.

## 96257ab | Implementation

| File or function | Change |
|---|---|
| atlas.cjs 8–73 | Load NLP dependencies on demand. Decode the corpus entities directly. Parse dispatch suffixes, estimated dates, malformed hours, authors, topics and provenance. |
| atlas.cjs 117–192 | Add shared time windows, anchored weekdays, last year, next month, month segments and week-end rules. |
| atlas.cjs 193–279 | Add country codes, normalized city candidates, contextual tie breaking, source-separated extraction, representative points and median date fallback. |
| atlas.cjs 280–288 | Encode queries and articles with normalized 384-dimensional MiniLM vectors. |
| atlas.cjs 344–412 | Count absent tags, embed groups of 16, index batches of 500, verify counts, swap the alias and retire only unaliased prior v2 generations. |
| atlas.cjs 413–485 | Return ten results per page, allow partial lexical matches, separate proximity ranking from strict filters and implement variants A through D. |
| atlas.cjs 486–533 | Add fuzzy suggestions, nested place counts, editorial comparisons and filtered daily counts. |
| atlas.cjs 534–757 | Connect search controls, suggestions, map, chart and API routes. Support a configurable local port. |
| atlas.cjs 758–end | Extend parser, date, pagination, metric and live service checks. Export functions used by evaluation. |
| elasticsearch-index.json | Keep the original body, published, mentions and locations names. Add prefix and exact title fields, custom body analyzer, nested records, provenance, country labels, topics, representative point and content_vector. |
| world.json | Add simplified country outlines and centroids derived from local QGIS layers. RU and UA use grouped regional geometries. Historical aliases use modern approximations. |
| web/index.html | Add the title list, proximity selector, map, rankings and daily chart inside the existing interface. |
| evaluate.cjs | Sample 500 articles, prepare 50 manual annotations, pool 15 queries across four variants, validate judgments and calculate extraction and retrieval scores. |
| package.json and package-lock.json | Replace the entity dependency with the corpus decoder and add Transformers.js 3.5.2. Retire the incompatible lockfile. A connected npm install must generate the new lock. |

## 05b01cf | Map correction

Handle Polygon and MultiPolygon data separately. Coordinate validation then passed for all 3,993 exterior rings.

## 3eaa7a7 | Report and demo

README.md and docs/live-demo.md describe the revised startup and evaluation workflow. The eight-page PDF and seven-slide PowerPoint use the revised design, verified parser figures, pending evaluation status and source attribution. The original screenshot has not been regenerated.

## Verification limits

The full corpus yielded 21,578 unique IDs, 875 articles with authors and 11,367 with topics. Of the dates, 21,576 parsed as regular timestamps, one is a source estimate and one is day-only. All 147 editorial labels resolve to code entries. This is lookup coverage only.

Offline checks exercised 60 ranking request configurations with a test embedding and a small fixture gazetteer, synthetic metric cases, date windows and HTTP validation. They did not measure live relevance. The machine denied npm registry access. Elasticsearch was unavailable. Full indexing, real embeddings and NLP, analyzer output, autocomplete ordering, map counts, histogram values and human evaluation remain unverified. The weights are provisional until tuned on separate queries.

## Local dependency installation and second test run

User ran npm install. The generated package-lock.json now records the resolved versions. npm reported three high-severity findings. Unit checks passed with real dependencies. A separate random 500-article geographic pilot produced TP 436, FP 160, FN 83, micro precision 73.15%, recall 84.01% and F1 78.21%. The sample and errors are in ../geo-pilot.json locally. The model download and Elasticsearch verification remain pending.

## Live Windows run

Sorted each 500-record batch by body length before embedding to reduce padding. Model inference returned 384 dimensions. Elasticsearch 8.19.17 ran on loopback using a workspace temporary directory. The live analyzer returned shower, continu, throughout, week, bahia. Windows C: free space fell below the temporary 2500 MB flood threshold. Writes stopped at 2500 articles. The partial preview uses this physical index directly and the production alias was never switched.

On the partial index all 60 ranking requests returned ordered finite scores. Browser checks covered both examples, article evidence, date switching, reset, pagination and analytics. API checks included autocomplete, validation errors, place counts and 237 daily buckets summing to 2500. A synthetic test verified scoring and rejection of unfinished labels. No human relevance scores were computed.

A live example exposed a month-long interval for "this afternoon". Corrected implied-day handling and calendar week, month and year expressions, including line breaks. Added regression tests. These fixes require a rebuild before they appear in the partial preview. The revised extraction pass on all 21578 records found 15722 with mentions and no missing publication days. Representative points came from 18376 datelines, 644 body references and 650 country fallbacks. 1908 remained empty. Country extraction versus PLACES gave TP 18795, FP 8231, FN 3975. Micro precision 69.54%, recall 82.54%, F1 75.49%.
