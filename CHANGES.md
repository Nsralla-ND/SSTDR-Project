# Changes from the first version

- The importer now keeps authors, topics, normalized time intervals, and the source used to choose an article’s location.
- The mapping adds a custom body analyzer, title prefixes, nested fields, and a MiniLM vector.
- Search uses BM25, vector similarity, and distance from the chosen date and place. The original filters are available in exact mode.
- Headline suggestions start at three characters. Exact prefixes rank ahead of fuzzy matches, with Reuters ID breaking ties.
- The top-place map uses the most common resolved country for a name. The resolver treats Washington as Washington, D.C. unless the article contains UK context.
- The evaluation script prepares a 500-article geography sample, 50 date articles, and 15 pooled searches.

The report and slides now document the revised version. The hand-labeled date and retrieval results still need to be completed by the team.
