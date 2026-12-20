-- Older installations created movies lazily on the first request.
CREATE TABLE IF NOT EXISTS movies (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tmdbId INTEGER, title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'plantowatch', posterPath TEXT, overview TEXT,
  releaseDate TEXT, runtime INTEGER, notes TEXT NOT NULL DEFAULT '',
  imdbRating TEXT, rtRating TEXT, addedAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
ALTER TABLE series ADD COLUMN genreIds TEXT;
ALTER TABLE movies ADD COLUMN genreIds TEXT;
CREATE INDEX IF NOT EXISTS idx_series_tmdb ON series(tmdbId);
CREATE INDEX IF NOT EXISTS idx_movies_tmdb ON movies(tmdbId);
CREATE INDEX IF NOT EXISTS idx_watched_at ON watchedEpisodes(watchedAt);
CREATE INDEX IF NOT EXISTS idx_movies_status_updated ON movies(status,updatedAt);
CREATE INDEX IF NOT EXISTS idx_tv_list_rank ON tv_list_items(listId,rank,listedAt);

-- Same contract as the TV worker. No device credentials or pairing tables here.
CREATE TABLE IF NOT EXISTS tv_activity (key TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tv_playback (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, tmdbId INTEGER NOT NULL,
  season INTEGER NOT NULL DEFAULT -1, episode INTEGER NOT NULL DEFAULT -1,
  progress REAL NOT NULL, pausedAt TEXT NOT NULL, UNIQUE(kind,tmdbId,season,episode)
);

-- Update the shared activity feed in the same transaction, whichever client wrote.
CREATE TRIGGER IF NOT EXISTS tv_episode_added AFTER INSERT ON watchedEpisodes
BEGIN
  DELETE FROM tv_playback WHERE kind='episode' AND tmdbId=(SELECT tmdbId FROM series WHERE id=NEW.seriesId)
    AND season=NEW.seasonNumber AND episode=NEW.episodeNumber;
  UPDATE series SET updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.seriesId;
  INSERT INTO tv_activity(key,at) VALUES ('episodes',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_episode_removed AFTER DELETE ON watchedEpisodes
BEGIN
  UPDATE series SET updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    status=iif(OLD.seasonNumber>0 AND status IN ('completed','plantowatch'), 'watching', status)
    WHERE id=OLD.seriesId;
  INSERT INTO tv_activity(key,at) VALUES ('episodes',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_pause_removed AFTER DELETE ON tv_playback
BEGIN
  INSERT INTO tv_activity(key,at) VALUES (iif(OLD.kind='movie', 'paused_movies', 'paused_episodes'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_movie_done AFTER UPDATE OF status ON movies
WHEN NEW.status IN ('completed','dropped') AND NEW.status<>OLD.status
BEGIN
  DELETE FROM tv_playback WHERE kind='movie' AND tmdbId=NEW.tmdbId;
END;
CREATE TRIGGER IF NOT EXISTS tv_movies_added AFTER INSERT ON movies
BEGIN
  INSERT INTO tv_activity(key,at) VALUES ('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('movies',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_movies_removed AFTER DELETE ON movies
BEGIN
  DELETE FROM tv_playback WHERE kind='movie' AND tmdbId=OLD.tmdbId AND NOT EXISTS (SELECT 1 FROM movies WHERE tmdbId=OLD.tmdbId);
  INSERT INTO tv_activity(key,at) VALUES ('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('movies',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_movies_status AFTER UPDATE OF status ON movies WHEN NEW.status<>OLD.status
BEGIN
  INSERT INTO tv_activity(key,at) VALUES ('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('movies',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_series_added AFTER INSERT ON series
BEGIN
  INSERT INTO tv_activity(key,at) VALUES ('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('episodes',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_series_removed AFTER DELETE ON series
BEGIN
  DELETE FROM tv_playback WHERE kind='episode' AND tmdbId=OLD.tmdbId AND NOT EXISTS (SELECT 1 FROM series WHERE tmdbId=OLD.tmdbId);
  INSERT INTO tv_activity(key,at) VALUES ('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('episodes',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_series_status AFTER UPDATE OF status ON series WHEN NEW.status<>OLD.status
BEGIN
  INSERT INTO tv_activity(key,at) VALUES ('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now')),('episodes',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
