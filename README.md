# Reuters Atlas

Reuters Atlas is our Information Retrieval project. It searches the Reuters-21578 newswire archive by keyword, date and place.

Yousef, Saed and Nsralla

**[Open the live demo](https://reuters-atlas-production.up.railway.app/?example=new-york)**. It opens with the New York debt search ready to try.

## Rebuild the index

Install Node.js 22 or later and Docker with Compose. Run these commands from the repository root.

```sh
docker compose up -d --wait
npm ci
node atlas.cjs test
```

Download the [Reuters-21578 archive from UCI](https://archive.ics.uci.edu/ml/machine-learning-databases/reuters21578-mld/reuters21578.tar.gz). Extract it into a folder named `reuters21578` in the repository root. The folder should directly contain all 22 files, from `reut2-000.sgm` through `reut2-021.sgm`.

```sh
node atlas.cjs index ./reuters21578
node atlas.cjs verify
node atlas.cjs serve
```

You can also run `node atlas.cjs index /path/to/reuters21578.tar.gz` or omit the path to download the archive during indexing. The build reads the [index settings and mapping](elasticsearch-index.json) and should finish with 21,578 articles. Once it finishes, `verify` checks the document count and five searches. Later, start Elasticsearch and run `node atlas.cjs serve` to reuse the existing index.

Open [Reuters Atlas](http://127.0.0.1:8080). Elasticsearch is available locally at [port 9200](http://127.0.0.1:9200).

### Windows without Docker

Download the Elasticsearch 8.19.17 Windows ZIP. From the extracted Elasticsearch folder, run this line in PowerShell and leave that window open.

```powershell
.\bin\elasticsearch.bat --% -Ecluster.name=reuters-atlas -Ediscovery.type=single-node -Enetwork.host=127.0.0.1 -Ehttp.port=9200 -Expack.security.enabled=false
```

Once port 9200 responds, return to the repository in a second terminal. Run the same setup above starting at `npm ci`. Use `npm.cmd ci` if PowerShell blocks the npm script.

## Try two searches

- **New York debt.** Click **Try the New York example**. It searches for `debt` on February 26, 1987, in New York with a 25 km radius. Open Reuters article #26 to see its place evidence.
- **Cocoa in Salvador.** Clear the radius fields and search for `cocoa`, place `Salvador`, and date `1987-02-22`. Article #1 appears under **Dates mentioned in the article**. Switch to **Publication date** and it drops out because Reuters published it on February 26.

![New York debt search showing Reuters article 26 as the first result](docs/new-york-demo.png)

## Submission files

- [Elasticsearch mapping and settings](elasticsearch-index.json)
- [Project report](docs/Reuters-Atlas-Report.pdf)
- [Presentation slides](docs/Reuters-Atlas-Presentation.pptx)
- [Live demo steps](docs/live-demo.md)

Corpus: [Reuters-21578 Text Categorization Collection, UCI Machine Learning Repository](https://doi.org/10.24432/C52G6M).
