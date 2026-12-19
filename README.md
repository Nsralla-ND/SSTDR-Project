# Reuters Atlas

**Yousef, Saed, and Nsralla**

Reuters Atlas searches the 1987 Reuters-21578 newswire collection by keywords, time, and location. It combines these criteria in one Elasticsearch query and displays the evidence extracted from each article.

## Run on Windows

Use Node.js 22 or later and Elasticsearch 8.x. For the native setup used in the project demonstration, use matching Elasticsearch and Kibana 8.19.17 Windows ZIPs. Kibana is optional for running the search interface.

1. In the Elasticsearch installation folder, run the following as one PowerShell line and keep the window open.

       .\bin\elasticsearch.bat --% -Ecluster.name=reuters-atlas -Ediscovery.type=single-node -Enetwork.host=127.0.0.1 -Ehttp.port=9200 -Expack.security.enabled=false

   The address is loopback only. For the classroom instance, Reuters Atlas connects over local HTTP.

2. Open a second PowerShell window in the folder containing atlas.cjs and install dependencies. Use npm.cmd ci when a lock file is present.

       npm.cmd install
       node atlas.cjs test

3. If this is a fresh Elasticsearch installation, index the archive. The default source is the original Reuters collection at UCI. A local .tar.gz or a folder containing the 22 SGML files can be supplied after the index command.

       node atlas.cjs index
       node atlas.cjs verify
       node atlas.cjs serve

4. Open [Reuters Atlas](http://127.0.0.1:8080/). If using the previously initialized Elasticsearch data directory, skip the index command and start with verify.

## Verify the demo

- Verify expects exactly 21,578 articles and runs five known-answer searches, including expected exclusions.
- The New York example combines debt, 1987-02-26, New York and a 25 km radius. Reuters article #26 is a known match.
- Compare publication and mention searches with cocoa, Salvador, and 1987-02-22. Reuters article #1 mentions February 22 and was published February 26.
- In Kibana Dev Tools, run GET reuters-atlas/_count to show the live document count.
- Indexing coverage counts report how many articles have each field. A place may remain searchable by name without any coordinates.

## Thirty-minute discussion

| Time | Presenter | Topic |
|---|---|---|
| 0–10 min | Yousef | Reuters SGML, NEWID, ingestion, index mapping and corpus count. |
| 10–20 min | Saed | Relative dates, publication and mention modes, and Boolean query filters. |
| 20–27 min | Nsralla | Place provenance, city coordinates, the search interface, and the live demo. |
| 27–30 min | All three | Verification results, limitations, and questions. |

Corpus citation: [Reuters-21578 Text Categorization Collection, UCI Machine Learning Repository](https://doi.org/10.24432/C52G6M).
