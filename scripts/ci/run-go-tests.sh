#!/usr/bin/env bash
# Run the Go test suites for one CI mode.
#
#   gate     every package once with the file store, the store-dependent
#            packages again with etcd, the coverage gate, and both bilingual
#            executable guides from docs/ (merge gating)
#   nightly  the same full regression (scripts/ci/store_regression.py: every
#            package under the race detector, then the tagged ADS
#            runtime/cache suites against native PMS/ADS) with file, etcd,
#            MySQL and MongoDB, each on a store this run owns; the etcd and
#            MongoDB setup guides, the quick start with the declared minimum
#            and the latest Go release, govulncheck and the CI script tests;
#            on Linux with Docker
#   weekly   every package with the latest Go release (the gate uses the
#            go.mod/CI release), the evaluation benchmarks against master as
#            of May 2026, and staticcheck
#   regression
#            after every merge to master: race-detector run of every package
#            with the file store and the executable guides from docs/; on Linux
#
# nightly, weekly and regression never stop at the first failure: each suite
# writes its results to RESULTS_DIR (go test -json streams plus checks.txt
# lines of name=exit_status:log_file) for scripts/ci/test_report.py, and the
# script exits non-zero at the end if anything failed.
set -euo pipefail
cd "$(dirname "$0")/../.."

mode=${1:?usage: run-go-tests.sh gate|nightly|weekly|regression}
# The protected worker allocates from the Linux pool. Only charming may
# execute the official Nightly suite, even if a second pool member returns.
# Keep local development and the separate manual macOS trial independent.
if [[ "$mode" == nightly && "${GITHUB_WORKFLOW_REF:-}" == */.github/workflows/nightly.yml@* ]]; then
  if [[ "${RUNNER_ENVIRONMENT:-}/${RUNNER_NAME:-}/${RUNNER_OS:-}/${RUNNER_ARCH:-}" != self-hosted/charming-speedle-2/Linux/X64 ]]; then
    echo 'Nightly requires self-hosted charming-speedle-2 on Linux X64.' >&2
    exit 1
  fi
fi

# Docker Desktop on macOS stores registry credentials in the login keychain,
# which a runner service cannot open, so every image pull fails. The tests
# pull only public images: give Docker a copy of the user's config without
# the credential store, keeping its contexts so it still reaches the daemon.
user_docker_config=${DOCKER_CONFIG:-${HOME}/.docker}
if [[ "$(uname -s)" == Darwin && -f "${user_docker_config}/config.json" ]] &&
   grep -qE '"(credsStore|credHelpers)"' "${user_docker_config}/config.json"; then
  DOCKER_CONFIG=$(mktemp -d "${TMPDIR:-/tmp}/speedle-docker-config.XXXXXX")
  trap 'rm -rf "${DOCKER_CONFIG}"' EXIT
  python3 -I - "${user_docker_config}/config.json" "${DOCKER_CONFIG}/config.json" <<'PY'
import sys; sys.flags.isolated or sys.exit("run with python3 -I"); sys.flags.optimize == 0 or sys.exit("python3 inline checks require optimization to be disabled")
import os; unsafe = any(p in sys.path for p in ("", ".", os.getcwd(), os.environ.get("GITHUB_WORKSPACE")) if p is not None); unsafe and sys.exit("python3 -I must exclude the checkout and working directory from sys.path")
import json, sys
config = json.load(open(sys.argv[1]))
for key in ("credsStore", "credHelpers", "auths"):
    config.pop(key, None)
json.dump(config, open(sys.argv[2], "w"))
PY
  if [[ -d "${user_docker_config}/contexts" ]]; then
    ln -s "${user_docker_config}/contexts" "${DOCKER_CONFIG}/contexts"
  fi
  export DOCKER_CONFIG
fi
results=${RESULTS_DIR:-test-results}

# The gate reruns only these packages with etcd; nightly reruns every
# package, whose STORE_TYPE-aware fixtures (testutil/storetest) then use etcd.
store_dependent=(./pkg/eval ./cmd/spctl/command)
# Exact supported toolchains for the current source module: the declared
# minimum (go.mod) and the latest stable release (https://go.dev/dl/?mode=json).
# The gate, quick and nightly regression build the module with the installed
# go.mod toolchain; nightly also exercises the documentation guides on both
# toolchains and weekly rebuilds every package on the latest release.
minimum_toolchain=go1.26.0
latest_toolchain=go1.27.5
weekly_toolchains=("${latest_toolchain}")
all_toolchains=("${minimum_toolchain}" "${latest_toolchain}")

packages() {
  # MongoDB runs in the nightly Linux job; generated protobuf packages,
  # samples and demos are not product code.
  local listed
  # Checked explicitly: errexit does not reach into command substitutions.
  listed=$(go list ./pkg/... ./cmd/... ./api/... | grep -v -e '/samples' -e '/pkg/store/mongodb' -e '/pkg/logging/demo' -e '/pb$') || return 1
  [[ -n "${listed}" ]] || { echo 'No Go packages found.' >&2; return 1; }
  printf '%s\n' "${listed}"
}

failed=0
check() {
  # check NAME COMMAND...: run COMMAND, record its status and log.
  local name=$1 status=0
  shift
  if [[ "$name" == *-full ]]; then
    "$@" 2>&1 | tee "${results}/${name}.log" || status=$?
  else
    "$@" > "${results}/${name}.log" 2>&1 || status=$?
  fi
  echo "${name}=${status}:${name}.log" >> "${results}/checks.txt"
  (( status == 0 )) || failed=1
  echo "${name}: exit ${status}"
}
with_docker() {
  # with_docker COMMAND...: run COMMAND where it can reach Docker. A runner
  # service started before its account joined the docker group lacks that
  # group; like run-mysql-tests.py, use the account's existing membership.
  if docker info > /dev/null 2>&1 || ! id -nG "$(id -un)" | grep -qw docker; then
    "$@"
  else
    sg docker -c "$(printf '%q ' "$@")"
  fi
}
run_govulncheck() {
  # Retry transient module-proxy or vulnerability-DB network failures without
  # retrying vulnerability findings or compile/analysis errors.
  local attempt=1 delay status output
  local -a delays=(5 15 30 60)
  while true; do
    status=0
    output=$(env GOTOOLCHAIN="${latest_toolchain}" \
      go run golang.org/x/vuln/cmd/govulncheck@v1.9.0 ./pkg/... ./cmd/... ./api/... 2>&1) || status=$?
    if (( status == 0 )); then
      [[ -z "${output}" ]] || printf '%s\n' "${output}"
      return 0
    fi
    if (( attempt > ${#delays[@]} )) || ! grep -Eq \
      'i/o timeout|TLS handshake timeout|unexpected EOF|(: |^)EOF($|[^[:alpha:]])|connection reset by peer|temporary failure in name resolution|no such host|server misbehaving|net/http: request canceled' \
      <<< "${output}"; then
      [[ -z "${output}" ]] || printf '%s\n' "${output}"
      return "${status}"
    fi
    delay=${SPEEDLE_NET_RETRY_DELAY:-${delays[$((attempt - 1))]}}
    printf 'govulncheck failed with transient network error (attempt %d/%d); retrying in %ss:\n%s\n' \
      "${attempt}" "$(( ${#delays[@]} + 1 ))" "${delay}" "${output}"
    sleep "${delay}"
    attempt=$((attempt + 1))
  done
}
set_race() {
  # Sets race to (-race), or to () with a failed check when no C compiler is
  # available for the race detector.
  race=(-race)
  if ! CGO_ENABLED=1 go env CC >/dev/null 2>&1 || ! command -v "$(go env CC)" >/dev/null 2>&1; then
    race=()
    echo "race=1:race.log" >> "${results}/checks.txt"
    echo 'The race detector needs a C compiler; tests ran without -race.' > "${results}/race.log"
    failed=1
  fi
}
gotest_json() {
  # gotest_json NAME [ENV=VALUE...] -- go test args...: run go test -json.
  local name=$1 status=0
  shift
  local -a envs=()
  while [[ $1 != -- ]]; do envs+=("$1"); shift; done
  shift
  env "${envs[@]}" go test -json "$@" > "${results}/${name}.json" 2> "${results}/${name}.stderr" || status=$?
  (( status == 0 )) || failed=1
  echo "${name}: exit ${status}"
}

case "${mode}" in
  gate)
    listed=$(packages); pkgs=(); while IFS= read -r package; do pkgs+=("${package}"); done <<< "${listed}"
    # The CLI tests run spctl as a subprocess; its profile is merged in.
    rm -f coverage-cli.out
    SPEEDLE_CLI_COVERPROFILE="${PWD}/coverage-cli.out" STORE_TYPE=file \
      go test -p 1 -count=1 -timeout 300s -coverprofile=coverage.out "${pkgs[@]}"
    STORE_TYPE=etcd go test -p 1 -count=1 -timeout 300s "${store_dependent[@]}"
    python3 -I scripts/ci/coverage.py coverage.out --merge coverage-cli.out \
      --min-file scripts/ci/coverage-min.txt "${pkgs[@]}"
    # The fork's tests are outside packages()'s product-package list. Run the
    # condition suite and its statement audit explicitly, retaining the global
    # coverage threshold above and reporting every audited exclusion separately.
    bash scripts/ci/condition-conformance.sh
    # Read the candidate's documentation on every run. These execute the actual
    # fenced commands/program/policy blocks; failures block the same test job.
    # The Quick Start install route installs the published release, whose
    # go.mod may declare a newer toolchain; the checker lets that release
    # select it and asserts that the source build stayed on the installed
    # go.mod toolchain. The embedded guide builds the published v1.9.0 module,
    # whose go.mod declares Go 1.27.4, so it needs the latest toolchain until a
    # release that declares the new minimum exists (#484).
    toolchain=$(go env GOVERSION)
    python3 -I website/tests/check_quick_start.py --toolchain "${toolchain}"
    python3 -I website/tests/check_embedded.py --toolchain "${latest_toolchain}" --candidate
    go test -count=1 ./website/tests/docscheck
    python3 -I website/tests/check_docs.py
    ;;
  nightly)
    mkdir -p "${results}"; : > "${results}/checks.txt"
    # A missing interpreter and an interpreter without safe -I support need
    # different fixes, so report them separately.
    if ! command -v python3 >/dev/null 2>&1; then
      echo 'python3 is required on self-hosted runners; install Python 3 before running this workflow.' >&2
      exit 1
    fi
    # A failing guard inside the trial conditions below would look like a false
    # input and silently run the full nightly, so check it separately first.
    if ! python3 -I -c 'import sys; sys.flags.isolated or sys.exit("run with python3 -I"); sys.flags.optimize == 0 or sys.exit("python3 inline checks require optimization to be disabled"); import os; unsafe = any(p in sys.path for p in ("", ".", os.getcwd(), os.environ.get("GITHUB_WORKSPACE")) if p is not None); unsafe and sys.exit("python3 -I must exclude the checkout and working directory from sys.path")' >/dev/null 2>&1; then
      echo 'python3 with safe -I support is required for isolated inline Python; install a Python 3 whose -I excludes the checkout and working directory from sys.path.' >&2
      exit 1
    fi
    mysql_only=false
    stores_only=false
    # A branch can be tried immediately through the existing protected worker.
    # Normal scheduled runs always include all backends. Parse the dispatch
    # inputs once so an unreadable or malformed payload fails the run instead
    # of falling through to the full nightly.
    if [[ "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]]; then
      trial_inputs=$(python3 -I -c 'import sys; sys.flags.isolated or sys.exit("run with python3 -I"); sys.flags.optimize == 0 or sys.exit("python3 inline checks require optimization to be disabled"); import os; unsafe = any(p in sys.path for p in ("", ".", os.getcwd(), os.environ.get("GITHUB_WORKSPACE")) if p is not None); unsafe and sys.exit("python3 -I must exclude the checkout and working directory from sys.path"); import json, sys; value = json.load(open(sys.argv[1])).get("inputs", {}); print("mysql_only=%d" % (value.get("mysql_only") is True or value.get("mysql_only") == "true")); print("stores_only=%d" % (value.get("stores_only") is True or value.get("stores_only") == "true"))' "${GITHUB_EVENT_PATH:-}") || {
        echo 'the workflow_dispatch event payload could not be read; refusing to guess between a trial and the full nightly.' >&2
        exit 1
      }
      case "${trial_inputs}" in *mysql_only=1*) mysql_only=true ;; esac
      case "${trial_inputs}" in *stores_only=1*) stores_only=true ;; esac
    fi
    if [[ "${mysql_only}" == true ]]; then
      check mysql-full python3 -I scripts/ci/run-mysql-tests.py
      check ci-script-tests bash -c 'python3 -I -m unittest discover -s scripts/tests -p "test_*.py" && node --test scripts/tests/*.cjs'
      exit "${failed}"
    fi
    if ! CGO_ENABLED=1 go env CC >/dev/null 2>&1 || ! command -v "$(go env CC)" >/dev/null 2>&1; then
      echo "race=1:race.log" >> "${results}/checks.txt"
      echo 'The race detector needs a C compiler; the full regressions cannot run.' > "${results}/race.log"
      failed=1
    fi
    # Every backend runs the identical regression; the launchers only provision
    # the store, and the engine writes <backend>-*.json into RESULTS_DIR.
    export RESULTS_DIR="${results}"
    check file-full env STORE_TYPE=file python3 -I scripts/ci/run-store-tests.py
    check etcd-full bash scripts/ci/validate-etcd.sh
    check mysql-full python3 -I scripts/ci/run-mysql-tests.py
    check mongodb-full bash scripts/ci/validate-mongodb.sh
    # Manual candidate validation can omit notification/report side effects.
    if [[ "${stores_only}" == true ]]; then
      check ci-script-tests bash -c 'python3 -I -m unittest discover -s scripts/tests -p "test_*.py" && node --test scripts/tests/*.cjs'
      exit "${failed}"
    fi
    check etcd-docs with_docker python3 -I website/tests/check_etcd.py
    check mongodb-docs with_docker python3 -I website/tests/check_mongodb.py
    # The install route installs the published release, whose go.mod may
    # declare a newer toolchain; the checker lets that release select it and
    # asserts that the source build stayed on the named toolchain.
    for toolchain in "${all_toolchains[@]}"; do
      check "quick-start-${toolchain}" python3 -I website/tests/check_quick_start.py --toolchain "${toolchain}"
    done
    # govulncheck matches its database and the standard library against the
    # toolchain in use, so analyze with the latest release, the same toolchain
    # releases are built with.
    check govulncheck run_govulncheck
    check ci-script-tests bash -c 'python3 -I -m unittest discover -s scripts/tests -p "test_*.py" && node --test scripts/tests/*.cjs'
    exit "${failed}"
    ;;
  regression)
    mkdir -p "${results}"; : > "${results}/checks.txt"
    listed=$(packages); pkgs=(); while IFS= read -r package; do pkgs+=("${package}"); done <<< "${listed}"
    set_race
    gotest_json go-file STORE_TYPE=file -- -p 1 -count=1 -timeout 600s "${race[@]}" "${pkgs[@]}"
    toolchain=$(go env GOVERSION)
    # The published release the guide installs may declare its own newer
    # toolchain; the checker lets that module select it.
    check quick-start python3 -I website/tests/check_quick_start.py --toolchain "${toolchain}"
    # The published v1.9.0 module the embedded guide builds declares Go 1.27.4;
    # use the latest toolchain until a release declares the new minimum (#484).
    check embedded python3 -I website/tests/check_embedded.py --toolchain "${latest_toolchain}" --candidate
    check docs-contract go test -count=1 ./website/tests/docscheck
    check docs python3 -I website/tests/check_docs.py
    exit "${failed}"
    ;;
  weekly)
    mkdir -p "${results}"; : > "${results}/checks.txt"
    listed=$(packages); pkgs=(); while IFS= read -r package; do pkgs+=("${package}"); done <<< "${listed}"
    for toolchain in "${weekly_toolchains[@]}"; do
      gotest_json "go-${toolchain}" GOTOOLCHAIN="${toolchain}" STORE_TYPE=file -- -p 1 -count=1 -timeout 600s "${pkgs[@]}"
    done
    gotest_json feature-large STORE_TYPE=file SPEEDLE_STRESS_POLICIES=100000 -- -race -count=1 -timeout 1200s -tags feature_stress ./pkg/eval -run '^TestFeatureLargePolicyRoleSets$'
    # Evaluation speed against master as it stood in May 2026, measured on
    # this runner in this run (scripts/ci/benchmark.py). Measure the latest
    # release, like the rest of this job, so the toolchain does not change the
    # baseline comparison.
    check performance env GOTOOLCHAIN="${latest_toolchain}" \
      python3 -I scripts/ci/benchmark.py --results "${results}"
    # Run the analyzer on the latest release, like govulncheck, so the analysis
    # is not limited to the minimum toolchain.
    check staticcheck env GOTOOLCHAIN="${latest_toolchain}" \
      go run honnef.co/go/tools/cmd/staticcheck@v0.8.2 ./pkg/... ./cmd/... ./api/...
    exit "${failed}"
    ;;
  *)
    echo "Unknown mode ${mode}." >&2
    exit 2
    ;;
esac
