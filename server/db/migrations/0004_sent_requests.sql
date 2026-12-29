-- The last answers to browsers' writes, by the id the browser gave the request: when an answer is lost on the way,
-- the browser sends the same request again and gets the same answer, and nothing is applied twice (server/repo.ts).
CREATE TABLE IF NOT EXISTS sent_requests (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  answer TEXT NOT NULL
);
