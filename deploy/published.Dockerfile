# The published image, for a platform that deploys Dockerfiles from a
# repository: nothing is compiled on the server. The tag moves, so build without
# cache and with a pull (docs/self-hosting.md, "Deploy each new image by itself").
FROM ghcr.io/kaperkunde/kaido:main
