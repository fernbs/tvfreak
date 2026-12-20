-- A single home classification for web, addon and the TV library.
-- A title can be released without ever having been started.
CREATE INDEX IF NOT EXISTS idx_playback_recent ON tv_playback(kind,tmdbId,pausedAt DESC);
CREATE VIEW IF NOT EXISTS tv_series_queue AS
SELECT s.*, p.pausedAt, p.progress, p.season AS resumeSeason, p.episode AS resumeEpisode,
  CASE
    WHEN s.status = 'dropped' THEN 'dropped'
    WHEN p.id IS NOT NULL THEN 'watching'
    WHEN s.status = 'completed' THEN 'completed'
    WHEN NOT EXISTS (SELECT 1 FROM watchedEpisodes w WHERE w.seriesId=s.id AND w.seasonNumber>0)
      THEN 'watchlist'
    WHEN s.status = 'watching' OR s.nextEpisodeDate <= date('now') THEN 'watching'
    ELSE 'caughtup'
  END AS queue
FROM series s LEFT JOIN tv_playback p ON p.id=(
  SELECT id FROM tv_playback WHERE kind='episode' AND tmdbId=s.tmdbId AND progress>0 AND season>0
  ORDER BY pausedAt DESC, id DESC LIMIT 1
);

CREATE VIEW IF NOT EXISTS tv_movie_queue AS
SELECT m.*, p.pausedAt, p.progress,
  CASE
    WHEN m.status = 'dropped' THEN 'dropped'
    WHEN p.id IS NOT NULL THEN 'watching'
    WHEN m.status = 'completed' THEN 'completed'
    ELSE 'watchlist'
  END AS queue
FROM movies m LEFT JOIN tv_playback p ON p.kind='movie' AND p.tmdbId=m.tmdbId
  AND p.season=-1 AND p.episode=-1 AND p.progress>0;

CREATE TRIGGER IF NOT EXISTS tv_playback_started AFTER INSERT ON tv_playback WHEN NEW.progress>0
BEGIN
  INSERT INTO tv_activity(key,at) VALUES ('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_playback_cleared AFTER DELETE ON tv_playback WHEN OLD.progress>0
BEGIN
  INSERT INTO tv_activity(key,at) VALUES ('watchlist',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(key) DO UPDATE SET at=excluded.at;
END;
CREATE TRIGGER IF NOT EXISTS tv_series_dropped AFTER UPDATE OF status ON series
WHEN NEW.status='dropped' AND OLD.status<>'dropped'
BEGIN
  DELETE FROM tv_playback WHERE kind='episode' AND tmdbId=NEW.tmdbId;
END;
