import { describe, expect, it } from "vitest"

import { databaseMoves } from "./database"

const diff = (...lines: string[]) => ["@@ -1,7 +1,7 @@", ...lines].join("\n")
const compose = (from: string, to: string) =>
  diff(
    " services:",
    "   db:",
    `-    image: ${from}`,
    `+    image: ${to}`,
    "     restart: always",
  )
const moves = (patch: string | null, path = "docker-compose.yml") =>
  databaseMoves([{ path, patch }]).map(
    ({ database, from, to }) => `${database} ${from} ${to}`,
  )

describe("a database image of another major version", () => {
  it.each([
    ["postgres:16", "postgres:19", "postgres 16 19"],
    ["postgres:16.4-alpine", "postgres:19.0-alpine3.22", "postgres 16 19"],
    ["postgres:17", "postgres:16", "postgres 17 16"],
    ["postgres:16", "postgres:latest", "postgres 16 latest"],
    ["postgres:9.5", "postgres:9.6", "postgres 9.5 9.6"],
    ["docker.io/library/postgres:16", "postgres:18", "postgres 16 18"],
    [
      "localhost:5000/postgres:16",
      "localhost:5000/postgres:17",
      "postgres 16 17",
    ],
    ["postgres:16@sha256:aa", "postgres:19@sha256:bb", "postgres 16 19"],
    ["'postgres:16'", '"postgres:19"', "postgres 16 19"],
    ["postgres:${PG:-16}", "postgres:${PG:-19}", "postgres 16 19"],
    ["pgvector/pgvector:pg17", "pgvector/pgvector:pg18", "postgres 17 18"],
    [
      "pgvector/pgvector:0.8.0-pg17",
      "pgvector/pgvector:0.8.1-pg18",
      "postgres 17 18",
    ],
    ["postgres:16", "pgvector/pgvector:pg18", "postgres 16 18"],
    ["postgis/postgis:16-3.4", "postgis/postgis:17-3.5", "postgres 16 17"],
    [
      "timescale/timescaledb:2.14.2-pg16",
      "timescale/timescaledb:2.17.0-pg17",
      "postgres 16 17",
    ],
    [
      "timescale/timescaledb-ha:pg16.2-ts2.14",
      "timescale/timescaledb-ha:pg17.1-ts2.17",
      "postgres 16 17",
    ],
    [
      "bitnami/postgresql:16.3.0",
      "bitnami/postgresql:17.0.0",
      "postgres 16 17",
    ],
    ["mysql:8.4", "mysql:9.1", "mysql 8 9"],
    ["mariadb:10.11", "mariadb:11.4", "mariadb 10 11"],
    ["mongo:7.0-jammy", "mongo:8.0", "mongo 7 8"],
    ["mongo:4.2", "mongo:4.4", "mongo 4.2 4.4"],
    [
      "docker.elastic.co/elasticsearch/elasticsearch:8.15.0",
      "docker.elastic.co/elasticsearch/elasticsearch:9.0.0",
      "elasticsearch 8 9",
    ],
    [
      "opensearchproject/opensearch:2",
      "opensearchproject/opensearch:3",
      "opensearch 2 3",
    ],
  ])("sees %s to %s", (from, to, found) => {
    expect(moves(compose(from, to))).toEqual([found])
  })

  it.each([
    ["postgres:16.3", "postgres:16.4"],
    ["postgres:16@sha256:aa", "postgres:16@sha256:bb"],
    ["postgres:latest", "postgres:17"],
    ["postgres:16", "postgres:$PG"],
    ["postgis/postgis:16-3.4", "postgis/postgis:16-3.5"],
    ["pgvector/pgvector:0.7.0-pg16", "pgvector/pgvector:1.0.0-pg16"],
    ["timescale/timescaledb:1.0", "timescale/timescaledb:2.0"],
    [
      "prometheuscommunity/postgres-exporter:v0.15",
      "prometheuscommunity/postgres-exporter:v1.0",
    ],
    [
      "prodrigestivill/postgres-backup-local:16",
      "prodrigestivill/postgres-backup-local:17",
    ],
    ["mongo-express:1", "mongo-express:2"],
    [
      "opensearchproject/opensearch-dashboards:2",
      "opensearchproject/opensearch-dashboards:3",
    ],
    ["redis:7", "redis:8"],
    ["node:22", "node:24"],
  ])("lets %s to %s through", (from, to) => {
    expect(moves(compose(from, to))).toEqual([])
  })

  it.each([
    "deploy/compose.prod.yaml",
    "docker-compose.dev.yml",
    "k8s/db.yaml",
    "apps/latest/compose.yml",
  ])("counts %s", (path) => {
    expect(moves(compose("postgres:16", "postgres:19"), path)).toHaveLength(1)
  })

  it.each([
    ".github/workflows/ci.yml",
    ".gitlab-ci.yml",
    ".forgejo/workflows/check.yaml",
    ".woodpecker.yml",
    "azure-pipelines.yml",
    "docker-compose.test.yml",
    "compose.e2e.yaml",
    "ci/compose.yml",
    "tests/compose.yml",
    "README.md",
    "src/db.ts",
  ])("does not count %s", (path) => {
    expect(moves(compose("postgres:16", "postgres:19"), path)).toEqual([])
  })

  it("does not count a service or a stage for tests", () => {
    expect(
      moves(
        diff(
          " services:",
          "   db-test:",
          "-    image: postgres:16",
          "+    image: postgres:19",
        ),
      ),
    ).toEqual([])
    expect(
      moves(
        diff("-FROM postgres:16 AS test", "+FROM postgres:19 AS test"),
        "Dockerfile",
      ),
    ).toEqual([])
  })

  it("reads Dockerfiles, also with the version in an argument", () => {
    const patch = diff("-FROM postgres:16-alpine", "+FROM postgres:19-alpine")
    for (const path of ["Dockerfile", "db/Dockerfile.prod", "db.Dockerfile"]) {
      expect(moves(patch, path)).toEqual(["postgres 16 19"])
    }
    expect(
      moves(
        diff(
          "-ARG PG=16",
          "+ARG PG=19",
          " FROM --platform=linux/amd64 postgres:${PG}-alpine",
        ),
        "Dockerfile",
      ),
    ).toEqual(["postgres 16 19"])
  })

  it("reads a tag on a line of its own", () => {
    expect(
      moves(
        diff(
          " image:",
          "   repository: bitnami/postgresql",
          "-  tag: 16.3.0",
          "+  tag: 17.0.0",
        ),
        "chart/values.yaml",
      ),
    ).toEqual(["postgres 16 17"])
    expect(
      moves(
        diff(
          " images:",
          "   - name: postgres",
          '-    newTag: "16"',
          '+    newTag: "17"',
        ),
        "kustomization.yaml",
      ),
    ).toEqual(["postgres 16 17"])
  })

  it("keeps two databases apart, and names the same move once", () => {
    const patch = diff(
      "   db:",
      "-    image: postgres:16",
      "+    image: postgres:19",
      "   other:",
      "     image: postgres:17",
      "   shop:",
      "-    image: mysql:8.4",
      "+    image: mysql:9.0",
    )
    expect(
      databaseMoves([
        { path: "compose.yml", patch },
        { path: "compose.prod.yml", patch },
      ]),
    ).toEqual([
      { database: "postgres", from: "16", to: "19" },
      { database: "mysql", from: "8", to: "9" },
    ])
  })

  it("is not one where a database only comes, goes or is commented on", () => {
    expect(moves(diff("+    image: postgres:19"))).toEqual([])
    expect(moves(diff("-    image: postgres:16"))).toEqual([])
    expect(
      moves(diff("-    # image: postgres:16", "+    # image: postgres:19")),
    ).toEqual([])
    expect(moves(null)).toEqual([])
  })
})
