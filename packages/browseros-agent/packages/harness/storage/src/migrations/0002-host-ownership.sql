-- 每个库只有一个写入 owner。释放保留代次，旧句柄永远不能作用于下一次授予。
CREATE TABLE harness_host_ownership (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  generation INTEGER NOT NULL CHECK (generation >= 0),
  host_epoch TEXT CHECK (host_epoch IS NULL OR (host_epoch <> '' AND generation > 0))
) STRICT;
--> statement-breakpoint

INSERT INTO harness_host_ownership (singleton, generation, host_epoch) VALUES (1, 0, NULL);
