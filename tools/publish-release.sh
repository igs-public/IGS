#!/usr/bin/env bash
set -euo pipefail
tag="v$VERSION"
[[ "$GITHUB_REF" == "refs/tags/$tag" ]] || exit 1
registry="ghcr.io/${GITHUB_REPOSITORY_OWNER,,}"
repo="$GITHUB_REPOSITORY"
# Confirm that the tag still points at the validated commit, including annotated tags.
[[ "$(gh api "repos/$repo/commits/$tag" --jq .sha)" == "$GITHUB_SHA" ]] || exit 1
sha256sum -c SHA256SUMS.txt
for arch in amd64 arm64; do
  docker load -i "images-$arch.tar.gz"
  for service in api web; do
    image="$registry/igs-$service:test-$arch"
    [[ "$(docker image inspect "$image" --format '{{.Architecture}}')" == "$arch" ]] || exit 1
  done
done
# Only resume drafts belonging to this exact pair. Never replace a published release.
marker="IGS $GITHUB_SHA / $ELECTRON_SHA"
if gh release view "$tag" --repo "$repo" --json isDraft,body > release.json; then
  jq -e --arg marker "$marker" '.isDraft and (.body | contains($marker))' release.json
else
  gh release create "$tag" --repo "$repo" --draft --verify-tag --generate-notes --notes "$marker"
fi
if [[ "${PRIVATE_BUILD:-true}" != false ]]; then
  [[ "$(gh api "repos/$repo" --jq .private)" == true ]] || exit 1
  sha256sum images-{amd64,arm64}.tar.gz >> SHA256SUMS.txt
  gh release upload "$tag" --repo "$repo" --clobber images-{amd64,arm64}.tar.gz
fi
gh release upload "$tag" --repo "$repo" --clobber "IGS-Inventory-$VERSION-win-x64.exe" \
  "IGS-Inventory-$VERSION-mac-x64.dmg" \
  electron-source.zip server-source.zip revisions.json SHA256SUMS.txt
if [[ "${PRIVATE_BUILD:-true}" != false ]]; then
  gh release edit "$tag" --repo "$repo" --draft=false
  exit 0
fi
for service in api web; do
  image="$registry/igs-$service"
  for arch in amd64 arm64; do
    docker tag "$image:test-$arch" "$image:$VERSION-$arch"
    docker push "$image:$VERSION-$arch"
  done
done
for service in api web; do
  image="$registry/igs-$service"
  docker buildx imagetools create -t "$image:$VERSION" "$image:$VERSION-amd64" "$image:$VERSION-arm64"
  docker buildx imagetools inspect "$image:$VERSION"
done
gh release edit "$tag" --repo "$repo" --draft=false
