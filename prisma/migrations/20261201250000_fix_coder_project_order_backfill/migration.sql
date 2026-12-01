-- Re-seed the projects index's order the way the list displayed it before the
-- column existed: per user, projects with chats first (recently updated first),
-- then the empty ones, the same order inside each group.
UPDATE "CoderProject" p
SET "order" = t.rn
FROM (
  SELECT
    p."id",
    ROW_NUMBER() OVER (
      PARTITION BY p."userId"
      ORDER BY (SELECT COUNT(*) FROM "ChatSession" c WHERE c."projectId" = p."id") = 0 ASC,
               p."updatedAt" DESC
    ) - 1 AS rn
  FROM "CoderProject" p
) t
WHERE p."id" = t."id";
