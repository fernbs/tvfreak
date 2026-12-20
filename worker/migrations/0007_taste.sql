-- Feedback is separate from watch history. "Seen elsewhere" never creates episodes.
CREATE TABLE IF NOT EXISTS tv_taste (
  kind TEXT NOT NULL CHECK(kind IN ('tv','movie')),
  tmdbId INTEGER NOT NULL,
  signal TEXT NOT NULL CHECK(signal IN ('seen','less','more')),
  title TEXT NOT NULL, genreIds TEXT NOT NULL, updatedAt TEXT NOT NULL,
  PRIMARY KEY (kind, tmdbId)
);
