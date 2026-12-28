#!/usr/bin/env bash
# Miracle's own tailnet device, set up the way Talent's is: a Tailscale container (miracle-tailnet,
# tailscaled in userspace networking, state in the miracle-tailnet-state volume) on host networking,
# serving the hub on 443 and 80 to the tailnet only, as https://miracle.<tailnet>.ts.net. Never Funnel.
#
#   bash scripts/linux/tailnet-device.sh [state-dir]
#
# state-dir: a copy of another install's /var/lib/tailscale (docker cp), loaded only into an empty
# volume so the device keeps its name on either OS. It holds private keys: never commit it.
# Requests through the device reach the hub from loopback carrying Serve's Tailscale-User-Login,
# which is how the Sigil knows you. Anything else on this machine must carry an agent token.
set -euo pipefail

name=miracle-tailnet
volume=miracle-tailnet-state
image=tailscale/tailscale:stable
port="${MIRACLE_PORT:-7440}"
state="${1:-}"

docker volume create "$volume" >/dev/null
if [[ -n "$state" ]]; then
	[[ -f "$state/tailscaled.state" ]] || { echo "$state has no tailscaled.state." >&2; exit 1; }
	if docker run --rm -v "$volume:/dst" --entrypoint sh "$image" -c '[ -z "$(ls -A /dst)" ]'; then
		docker run --rm -v "$volume:/dst" -v "$(cd "$state" && pwd):/src:ro" --entrypoint sh "$image" -c 'cp -a /src/. /dst/'
		echo "Loaded the device's state into $volume."
	else
		echo "$volume already has a state; leaving it."
	fi
fi

if ! docker inspect "$name" >/dev/null 2>&1; then
	# Host networking: Miracle is 127.0.0.1:$port from inside (Docker Desktop's 192.168.65.254 is
	# Windows-only). --port=0 keeps it off 41641, which this machine's own tailscaled may hold.
	docker run -d --name "$name" --network host --restart unless-stopped -v "$volume:/var/lib/tailscale" \
		--entrypoint tailscaled "$image" \
		--state=/var/lib/tailscale/tailscaled.state --statedir=/var/lib/tailscale \
		--tun=userspace-networking --socket=/var/run/tailscale/tailscaled.sock --port=0 >/dev/null
fi
docker start "$name" >/dev/null

ts() { docker exec "$name" tailscale --socket=/var/run/tailscale/tailscaled.sock "$@"; }
backend() { ts status --json --peers=false 2>/dev/null | sed -n 's/.*"BackendState": *"\([A-Za-z]*\)".*/\1/p' | head -1; }
for _ in $(seq 1 30); do
	[[ "$(backend)" =~ ^(Running|NeedsLogin)$ ]] && break
	sleep 1
done
if [[ "$(backend)" != "Running" ]]; then
	echo "The device needs a sign-in. Open the link it prints, then run this again:"
	ts up --hostname=miracle --timeout=5s || true
	exit 0
fi

# Its serve settings came over with the state, pointing at Windows' host address: point them here.
ts serve reset
ts serve --bg --https=443 "http://127.0.0.1:$port" >/dev/null
ts serve --bg --http=80 "http://127.0.0.1:$port" >/dev/null
ts serve status
echo "Serving https://$(ts status --json --peers=false | sed -n 's/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | head -1)/ to the tailnet."
