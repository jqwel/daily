CREATE TABLE IF NOT EXISTS terms (
  term INTEGER PRIMARY KEY, word TEXT NOT NULL UNIQUE, ipa TEXT NOT NULL, senses TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  member INTEGER PRIMARY KEY, term INTEGER NOT NULL REFERENCES terms,
  project TEXT NOT NULL, frequency INTEGER, source_count INTEGER NOT NULL,
  UNIQUE(term,project)
);
CREATE INDEX IF NOT EXISTS by_project ON members(project);
CREATE TABLE IF NOT EXISTS records (
  record INTEGER PRIMARY KEY, project TEXT NOT NULL, id TEXT NOT NULL,
  version BLOB NOT NULL UNIQUE CHECK(length(version)=32),
  en TEXT NOT NULL, zh TEXT NOT NULL, label TEXT NOT NULL, place TEXT NOT NULL, note TEXT
);
CREATE INDEX IF NOT EXISTS by_locator ON records(project,id);
CREATE TABLE IF NOT EXISTS occurrences (
  member INTEGER NOT NULL REFERENCES members ON DELETE CASCADE,
  position INTEGER NOT NULL, record INTEGER NOT NULL REFERENCES records,
  PRIMARY KEY(member,position), UNIQUE(record,member)
) WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS entries AS
  SELECT project,word,ipa,senses,frequency,source_count FROM terms JOIN members USING(term);
CREATE VIEW IF NOT EXISTS originals AS
  SELECT project,id,lower(hex(version)) AS version,en,zh,label,place,note FROM records;
CREATE VIEW IF NOT EXISTS links AS
  SELECT r.project,word,id,lower(hex(version)) AS version,position,en,zh,label,place,note
  FROM terms JOIN members m USING(term) JOIN occurrences USING(member) JOIN records r USING(record);
