# shellcheck shell=bash
# lib-host.sh — address of the backend VM. Source it; do not run it.
#
# This repository is public, so the address is not stored in it. Set
# LEAK_VM_IP, or put one line in ~/.config/leakdetector/deploy.env:
#   LEAK_VM_IP=<IPv4 address>
# Sets VM (ssh target) and VM_SSLIP (TLS host name on sslip.io).
# LEAK_DB_HOST still overrides the ssh target.
_host_file="${LEAK_HOST_FILE:-$HOME/.config/leakdetector/deploy.env}"
if [ -z "${LEAK_VM_IP:-}" ] && [ -r "$_host_file" ]; then
  LEAK_VM_IP=$(sed -n 's/^LEAK_VM_IP=//p' "$_host_file" | tail -1)
fi
if [[ ! "${LEAK_VM_IP:-}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
  echo "ERROR: backend VM address is not configured. Set LEAK_VM_IP, or add LEAK_VM_IP=<IPv4 address> to $_host_file" >&2
  exit 2
fi
# shellcheck disable=SC2034 # used by the scripts that source this file
VM="${LEAK_DB_HOST:-ubuntu@$LEAK_VM_IP}"
# shellcheck disable=SC2034
VM_SSLIP="${LEAK_VM_IP//./-}.sslip.io"
