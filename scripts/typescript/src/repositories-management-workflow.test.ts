import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const workflowPath = path.join(
  __dirname,
  '../../../.github/workflows/repositories-management.yml',
);
const workflowContent = fs.readFileSync(workflowPath, 'utf8');
const repositoryRoot = path.join(__dirname, '../../..');

const extractStepBlock = (stepName: string): string => {
  const stepStart = workflowContent.indexOf(`- name: ${stepName}`);
  expect(stepStart).toBeGreaterThanOrEqual(0);
  const nextStep = workflowContent.indexOf('- name:', stepStart + 1);
  return nextStep === -1
    ? workflowContent.slice(stepStart)
    : workflowContent.slice(stepStart, nextStep);
};

const stepKeyIndentation = 8;
const scriptIndentation = 10;

const extractRunScript = (stepName: string): string => {
  const stepBlock = extractStepBlock(stepName);
  const lines = stepBlock.split('\n');
  const runLineIndex = lines.findIndex((line) => /^\s*run: \|\s*$/.test(line));
  expect(runLineIndex).toBeGreaterThanOrEqual(0);
  const scriptLines: string[] = [];
  for (const line of lines.slice(runLineIndex + 1)) {
    if (line.trim() === '') {
      scriptLines.push('');
      continue;
    }
    const indentation = line.length - line.trimStart().length;
    if (indentation <= stepKeyIndentation) {
      break;
    }
    scriptLines.push(line.slice(scriptIndentation));
  }
  return scriptLines.join('\n');
};

const jobKeyIndentation = 2;

const extractJobBlock = (jobName: string): string => {
  const jobStart = workflowContent.indexOf(`\n  ${jobName}:\n`);
  if (jobStart === -1) {
    throw new Error(`the workflow declares no job named ${jobName}`);
  }
  const lines = workflowContent.slice(jobStart + 1).split('\n');
  const jobLines = [lines[0]];
  for (const line of lines.slice(1)) {
    const indentation = line.length - line.trimStart().length;
    if (line.trim() !== '' && indentation <= jobKeyIndentation) {
      break;
    }
    jobLines.push(line);
  }
  return jobLines.join('\n');
};

const jobLevelEnvironmentReferences = (
  jobName: string,
): Record<string, string> => {
  const lines = extractJobBlock(jobName).split('\n');
  const environmentLineIndex = lines.findIndex((line) => line === '    env:');
  if (environmentLineIndex === -1) {
    return {};
  }
  const references: Record<string, string> = {};
  for (const line of lines.slice(environmentLineIndex + 1)) {
    const declaration = /^ {6}([A-Za-z0-9_]+): (.+)$/.exec(line);
    if (declaration === null) {
      break;
    }
    references[declaration[1]] = declaration[2];
  }
  return references;
};

const patCredential = 'pat-credential-sentinel';
const appTokenCredential = 'app-token-sentinel';
const hsBotAppIdValue = 'hs-bot-app-id-sentinel';
const hsBotClientIdValue = 'hs-bot-client-id-sentinel';
const hsBotPrivateKeyValue = 'hs-bot-private-key-sentinel';
const organizationName = 'HiromiShikata';
const repositoryConfigJobName = 'repository-config';
const personalAccessTokenReference = '${{ secrets.GH_TOKEN }}';
const appTokenReference = '${{ steps.app-token.outputs.token }}';

const sentinelsByCredentialReference: Record<string, string> = {
  [personalAccessTokenReference]: patCredential,
  [appTokenReference]: appTokenCredential,
  '${{ secrets.HS_BOT_GH_AP_APP_ID }}': hsBotAppIdValue,
  '${{ secrets.HS_BOT_GH_AP_CLIENT_ID }}': hsBotClientIdValue,
  '${{ secrets.HS_BOT_GH_AP_PRIVATE_KEY }}': hsBotPrivateKeyValue,
};

const sentinelForCredentialReference = (reference: string): string => {
  const sentinel = sentinelsByCredentialReference[reference];
  if (sentinel === undefined) {
    throw new Error(
      `no sentinel is defined for the credential reference ${reference}`,
    );
  }
  return sentinel;
};

const stepEnvironmentReferences = (
  stepName: string,
): Record<string, string> => {
  const lines = extractStepBlock(stepName).split('\n');
  const environmentLineIndex = lines.findIndex(
    (line) => line === '        env:',
  );
  if (environmentLineIndex === -1) {
    return {};
  }
  const references: Record<string, string> = {};
  for (const line of lines.slice(environmentLineIndex + 1)) {
    const declaration = /^ {10}([A-Za-z0-9_]+): (.+)$/.exec(line);
    if (declaration === null) {
      break;
    }
    references[declaration[1]] = declaration[2];
  }
  return references;
};

const workflowCredentialEnvironment = (
  jobName: string,
  stepNames: string[],
): Record<string, string> => {
  const references: Record<string, string> = {
    ...jobLevelEnvironmentReferences(jobName),
  };
  for (const stepName of stepNames) {
    Object.assign(references, stepEnvironmentReferences(stepName));
  }
  return Object.fromEntries(
    Object.entries(references).map(([name, reference]) => [
      name,
      sentinelForCredentialReference(reference),
    ]),
  );
};

const planRestrictionResponseBody =
  '{"message": "Upgrade to GitHub Pro or make this repository public to enable this feature."}';

const ghStubSource = `#!/usr/bin/env bash
set -euo pipefail
args_json="$(printf '%s\\n' "$@" | jq -R . | jq -sc .)"
stdin_body=""
if [ "\${1:-}" = "secret" ]; then
  stdin_body="$(cat)"
fi
jq -cn --argjson args "$args_json" --arg token "\${GH_TOKEN:-}" --arg stdin "$stdin_body" \\
  '{args: $args, token: $token, stdin: $stdin}' >> "$STUB_GH_CALL_LOG"
if [ "\${1:-}" = "secret" ] || [ "\${1:-}" = "pr" ]; then
  exit 0
fi
if [ "\${1:-}" = "repo" ] && [ "\${2:-}" = "list" ]; then
  requested_fields=""
  previous=""
  for argument in "$@"; do
    if [ "$previous" = "--json" ]; then
      requested_fields="$argument"
    fi
    previous="$argument"
  done
  jq --arg fields "$requested_fields" \\
    '[ .[] | with_entries(select(.key as $key | ($fields | split(",")) | index($key))) ]' \\
    "$STUB_REPOSITORY_LIST_JSON"
  exit 0
fi
if [ "\${1:-}" = "api" ]; then
  endpoint="\${2:-}"
  jq_expression=""
  previous=""
  for argument in "$@"; do
    if [ "$previous" = "--jq" ]; then
      jq_expression="$argument"
    fi
    previous="$argument"
  done
  printf '%s\\n' "$endpoint" >> "$STUB_GH_API_LOG"
  case "$endpoint" in
    repos/*/pulls/[0-9]*)
      repository="$(printf '%s' "$endpoint" | sed -E 's#^repos/[^/]+/([^/]+)/pulls/.*#\\1#')"
      pull_request_number="$(printf '%s' "$endpoint" | sed -E 's#.*/pulls/([0-9]+)$#\\1#')"
      jq -c --arg repository "$repository" --argjson number "$pull_request_number" \\
        '(.[$repository] // []) | map(select(.number == $number)) | .[0] | {head: {sha: .headSha, ref: .headRef, repo: {full_name: .headRepository}}}' \\
        "$STUB_DEPENDABOT_PULL_REQUESTS_JSON" | jq -r "$jq_expression"
      exit 0
      ;;
    repos/*/pulls*)
      repository="$(printf '%s' "$endpoint" | sed -E 's#^repos/[^/]+/([^/]+)/pulls.*#\\1#')"
      case "$jq_expression" in
        *.head.sha*)
          jq -c --arg repository "$repository" --slurpfile updated "$STUB_OPEN_PULL_REQUEST_UPDATED_AT_JSON" --slurpfile common "$STUB_COMMON_FILE_PULL_REQUEST_INDEXES_JSON" \\
            '(.[$repository] // []) | to_entries | map(. as $entry | {head: {ref: (if ((($common[0][$repository] // []) | index($entry.key)) != null) then "project-common/update-common-files-20261213012807" else "feature" end), sha: ($repository + "-pull-request-" + (.key | tostring))}, updated_at: (($updated[0][$repository] // [])[.key] // "2099-01-01T00:00:00Z")})' \\
            "$STUB_OPEN_PULL_REQUEST_CHECK_RUNS_JSON" | jq -r "\${jq_expression:-.}"
          ;;
        *)
          for stub_gh_pulls_listing_failure_repository in $STUB_GH_PULLS_LISTING_FAILURE_REPOSITORIES; do
            if [ "$repository" = "$stub_gh_pulls_listing_failure_repository" ]; then
              echo "stub: gh api pulls listing failed for $repository" >&2
              exit 1
            fi
          done
          jq -c --arg repository "$repository" \\
            '(.[$repository] // []) | map({number: .number, html_url: .htmlUrl, user: {login: .login}, head: {ref: .headRef, repo: {full_name: .headRepository}}})' \\
            "$STUB_DEPENDABOT_PULL_REQUESTS_JSON" | jq -r "$jq_expression"
          ;;
      esac
      exit 0
      ;;
    repos/*/commits/*/check-runs*)
      repository="$(printf '%s' "$endpoint" | sed -E 's#^repos/[^/]+/([^/]+)/commits/.*#\\1#')"
      pull_request_index="$(printf '%s' "$endpoint" | sed -E 's#.*-pull-request-([0-9]+)/check-runs.*#\\1#')"
      jq -c --arg repository "$repository" --argjson index "$pull_request_index" \\
        '{check_runs: (((.[$repository] // [])[$index]) // [] | map({name: ., status: "completed", conclusion: "success"}))}' \\
        "$STUB_OPEN_PULL_REQUEST_CHECK_RUNS_JSON" | jq -r "\${jq_expression:-.}"
      exit 0
      ;;
    repos/*/contents/.github/workflows/umino-project.yml*)
      repository="$(printf '%s' "$endpoint" | sed -E 's#^repos/[^/]+/([^/]+)/contents/.*#\\1#')"
      for stub_common_workflow_repository in $STUB_REPOSITORIES_WITH_COMMON_WORKFLOW; do
        if [ "$repository" = "$stub_common_workflow_repository" ]; then
          exit 0
        fi
      done
      for stub_common_workflow_error_repository in $STUB_COMMON_WORKFLOW_ERROR_REPOSITORIES; do
        if [ "$repository" = "$stub_common_workflow_error_repository" ]; then
          echo "gh: Server Error (HTTP 500)" >&2
          exit 1
        fi
      done
      echo "gh: Not Found (HTTP 404)" >&2
      exit 1
      ;;
    repos/*/actions/variables/*)
      repository="$(printf '%s' "$endpoint" | sed -E 's#^repos/[^/]+/([^/]+)/actions/variables/.*#\\1#')"
      variable_state="$(jq -c --arg repository "$repository" '.[$repository] // {status: "missing"}' "$STUB_REPOSITORY_VARIABLES_JSON")"
      case "$(printf '%s' "$variable_state" | jq -r '.status')" in
        found)
          printf '%s\\n' "$variable_state" | jq -c '{name: "PULL_REQUEST_CHECKS_IN_REPOSITORY_CI", value: .value}' | jq -r "$jq_expression"
          ;;
        error)
          echo "gh: Server Error (HTTP 500)" >&2
          exit 1
          ;;
        *)
          echo "gh: Not Found (HTTP 404)" >&2
          exit 1
          ;;
      esac
      exit 0
      ;;
  esac
fi
echo "unexpected gh invocation: $*" >&2
exit 1
`;

const curlStubSource = `#!/usr/bin/env bash
set -uo pipefail
method="GET"
header_file=""
request_url=""
authorization=""
data=""
arguments=("$@")
index=0
while [ "$index" -lt "\${#arguments[@]}" ]; do
  argument="\${arguments[$index]}"
  case "$argument" in
    -X)
      index=$((index + 1))
      method="\${arguments[$index]}"
      ;;
    -D)
      index=$((index + 1))
      header_file="\${arguments[$index]}"
      ;;
    -d)
      index=$((index + 1))
      data="\${arguments[$index]}"
      ;;
    -w)
      index=$((index + 1))
      ;;
    -H)
      index=$((index + 1))
      header="\${arguments[$index]}"
      case "$header" in
        Authorization:*) authorization="\${header#Authorization: }" ;;
      esac
      ;;
    http*)
      request_url="$argument"
      ;;
  esac
  index=$((index + 1))
done
jq -cn \\
  --arg method "$method" \\
  --arg url "$request_url" \\
  --arg authorization "$authorization" \\
  --arg data "$data" \\
  '{method: $method, url: $url, authorization: $authorization, data: $data}' \\
  >> "$STUB_CURL_LOG"
if [ -n "$header_file" ]; then
  printf 'HTTP/2 200\\r\\nx-ratelimit-remaining: 4999\\r\\nx-ratelimit-reset: 9999999999\\r\\n\\r\\n' > "$header_file"
fi
status="200"
if [ "$method" = "GET" ]; then
  case "$request_url" in
    */protection) response_body="$(cat "$STUB_PROTECTION_RESPONSE_BODY")" ;;
    *) response_body="$(cat "$STUB_GET_RESPONSE_BODY")" ;;
  esac
else
  response_body='{}'
  if [ "$method" = "DELETE" ]; then
    status="204"
  fi
fi
for unprotected_repository in $STUB_UNPROTECTED_REPOSITORIES; do
  case "$request_url" in
    *"/repos/$STUB_ORGANIZATION_NAME/$unprotected_repository/branches/"*"/protection")
      if [ "$method" = "GET" ]; then
        status="404"
        response_body='{"message": "Branch not protected", "status": "404"}'
      fi
      ;;
  esac
done
for plan_gated_repository in $STUB_PLAN_GATED_REPOSITORIES; do
  case "$request_url" in
    *"/repos/$STUB_ORGANIZATION_NAME/$plan_gated_repository" | *"/repos/$STUB_ORGANIZATION_NAME/$plan_gated_repository/"*)
      status="403"
      response_body='${planRestrictionResponseBody}'
      ;;
  esac
done
if [ "$method" = "PUT" ]; then
  for plan_gated_put_repository in $STUB_PLAN_GATED_PUT_REPOSITORIES; do
    case "$request_url" in
      *"/repos/$STUB_ORGANIZATION_NAME/$plan_gated_put_repository/branches/"*"/protection")
        status="403"
        response_body='${planRestrictionResponseBody}'
        ;;
    esac
  done
fi
server_error_methods_apply="false"
if [ -z "$STUB_SERVER_ERROR_METHODS" ]; then
  server_error_methods_apply="true"
else
  for server_error_method in $STUB_SERVER_ERROR_METHODS; do
    if [ "$server_error_method" = "$method" ]; then
      server_error_methods_apply="true"
    fi
  done
fi
if [ "$server_error_methods_apply" = "true" ]; then
  for server_error_repository in $STUB_SERVER_ERROR_REPOSITORIES; do
    case "$request_url" in
      *"/repos/$STUB_ORGANIZATION_NAME/$server_error_repository" | *"/repos/$STUB_ORGANIZATION_NAME/$server_error_repository/"*)
        status="500"
        response_body='{"message": "Server Error"}'
        ;;
    esac
  done
fi
printf '%s\\n%s' "$response_body" "$status"
`;

const sleepStubSource = `#!/usr/bin/env bash
exit 0
`;

type RepositoryListEntry = {
  name: string;
  isArchived: boolean;
  isPrivate: boolean;
  isFork: boolean;
  defaultBranchRef: { name: string } | null;
};

type RecordedRequest = {
  method: string;
  url: string;
  authorization: string;
  data: string;
};

type StepRunResult = {
  status: number | null;
  output: string;
  requests: RecordedRequest[];
  readOnlyEndpoints: string[];
  ghCalls: GhCall[];
};

type GhCall = {
  args: string[];
  token: string;
  stdin: string;
};

const parseGhCall = (loggedLine: string): GhCall => {
  const parsed: unknown = JSON.parse(loggedLine);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('args' in parsed) ||
    !('token' in parsed) ||
    !('stdin' in parsed) ||
    !Array.isArray(parsed.args) ||
    typeof parsed.token !== 'string' ||
    typeof parsed.stdin !== 'string'
  ) {
    throw new Error(
      `the gh stub logged a line that is not a recorded call: ${loggedLine}`,
    );
  }
  return {
    args: parsed.args.filter(
      (argument): argument is string => typeof argument === 'string',
    ),
    token: parsed.token,
    stdin: parsed.stdin,
  };
};

const parseRecordedRequest = (loggedLine: string): RecordedRequest => {
  const parsed: unknown = JSON.parse(loggedLine);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('method' in parsed) ||
    !('url' in parsed) ||
    !('authorization' in parsed) ||
    !('data' in parsed) ||
    typeof parsed.method !== 'string' ||
    typeof parsed.url !== 'string' ||
    typeof parsed.authorization !== 'string' ||
    typeof parsed.data !== 'string'
  ) {
    throw new Error(
      `the curl stub logged a line that is not a recorded request: ${loggedLine}`,
    );
  }
  return {
    method: parsed.method,
    url: parsed.url,
    authorization: parsed.authorization,
    data: parsed.data,
  };
};

const emptyRulesetListResponse = '[]';

type DependabotPullRequestEntry = {
  number: number;
  login: string;
  htmlUrl?: string;
  headRef?: string;
  headSha?: string;
  headRepository?: string;
};

type RepositoryVariableState =
  | { status: 'found'; value: string }
  | { status: 'missing' }
  | { status: 'error' };

type StepRunRequest = {
  jobName?: string;
  stepNames: string[];
  repositories: RepositoryListEntry[];
  getResponseBody?: string;
  planGatedRepositories?: string[];
  planGatedPutRepositories?: string[];
  serverErrorRepositories?: string[];
  serverErrorMethods?: string[];
  alreadyRequiredContexts?: string[];
  unprotectedRepositories?: string[];
  openPullRequestCheckRuns?: Record<string, string[][]>;
  dependabotPullRequests?: Record<string, DependabotPullRequestEntry[]>;
  pullRequestListingFailureRepositories?: string[];
  repositoryVariables?: Record<string, RepositoryVariableState>;
  openPullRequestUpdatedAt?: Record<string, string[]>;
  commonFilePullRequestIndexes?: Record<string, number[]>;
  repositoriesWithCommonWorkflow?: string[];
  commonWorkflowErrorRepositories?: string[];
};

const runStepScripts = ({
  jobName = repositoryConfigJobName,
  stepNames,
  repositories,
  getResponseBody = emptyRulesetListResponse,
  planGatedRepositories = [],
  planGatedPutRepositories = [],
  serverErrorRepositories = [],
  serverErrorMethods = [],
  alreadyRequiredContexts,
  unprotectedRepositories = [],
  openPullRequestCheckRuns = {},
  dependabotPullRequests = {},
  pullRequestListingFailureRepositories = [],
  repositoryVariables = {},
  openPullRequestUpdatedAt = {},
  commonFilePullRequestIndexes = {},
  repositoriesWithCommonWorkflow = [],
  commonWorkflowErrorRepositories = [],
}: StepRunRequest): StepRunResult => {
  const sandbox = fs.mkdtempSync(
    path.join(os.tmpdir(), 'repositories-management-workflow-'),
  );
  const stubDirectory = path.join(sandbox, 'stubs');
  fs.mkdirSync(stubDirectory);
  const writeStub = (name: string, source: string): void => {
    fs.writeFileSync(path.join(stubDirectory, name), source, { mode: 0o755 });
  };
  writeStub('gh', ghStubSource);
  writeStub('curl', curlStubSource);
  writeStub('sleep', sleepStubSource);

  const repositoryListPath = path.join(sandbox, 'repositories.json');
  fs.writeFileSync(repositoryListPath, JSON.stringify(repositories));
  const curlLogPath = path.join(sandbox, 'curl.log');
  fs.writeFileSync(curlLogPath, '');
  const getResponseBodyPath = path.join(sandbox, 'get-response-body.json');
  fs.writeFileSync(getResponseBodyPath, getResponseBody);
  const protectionResponseBodyPath = path.join(
    sandbox,
    'protection-response-body.json',
  );
  fs.writeFileSync(
    protectionResponseBodyPath,
    JSON.stringify({
      required_status_checks: {
        strict: false,
        contexts: alreadyRequiredContexts ?? requiredStatusCheckContexts,
      },
    }),
  );
  const openPullRequestCheckRunsPath = path.join(
    sandbox,
    'open-pull-request-check-runs.json',
  );
  fs.writeFileSync(
    openPullRequestCheckRunsPath,
    JSON.stringify(openPullRequestCheckRuns),
  );
  const dependabotPullRequestsPath = path.join(
    sandbox,
    'dependabot-pull-requests.json',
  );
  fs.writeFileSync(
    dependabotPullRequestsPath,
    JSON.stringify(dependabotPullRequests),
  );
  const ghApiLogPath = path.join(sandbox, 'gh-api.log');
  fs.writeFileSync(ghApiLogPath, '');
  const ghCallLogPath = path.join(sandbox, 'gh-calls.log');
  fs.writeFileSync(ghCallLogPath, '');
  const repositoryVariablesPath = path.join(
    sandbox,
    'repository-variables.json',
  );
  fs.writeFileSync(
    repositoryVariablesPath,
    JSON.stringify(repositoryVariables),
  );
  const commonFilePullRequestIndexesPath = path.join(
    sandbox,
    'common-file-pull-request-indexes.json',
  );
  fs.writeFileSync(
    commonFilePullRequestIndexesPath,
    JSON.stringify(commonFilePullRequestIndexes),
  );
  const openPullRequestUpdatedAtPath = path.join(
    sandbox,
    'open-pull-request-updated-at.json',
  );
  fs.writeFileSync(
    openPullRequestUpdatedAtPath,
    JSON.stringify(openPullRequestUpdatedAt),
  );
  const helperPath = path.join(sandbox, 'gh_admin_api.sh');

  const script = ['set -e', ...stepNames.map(extractRunScript)]
    .join('\n')
    .replace(/\$\{\{ env\.ORG_NAME \}\}/g, organizationName)
    .replace(/\/tmp\/gh_admin_api\.sh/g, helperPath);

  const outcome = spawnSync('bash', ['-c', script], {
    cwd: sandbox,
    encoding: 'utf8',
    env: {
      PATH: `${stubDirectory}:${process.env.PATH ?? ''}`,
      HOME: sandbox,
      ...workflowCredentialEnvironment(jobName, stepNames),
      APP_TOKEN: appTokenCredential,
      STUB_REPOSITORY_LIST_JSON: repositoryListPath,
      STUB_CURL_LOG: curlLogPath,
      STUB_GH_CALL_LOG: ghCallLogPath,
      STUB_GET_RESPONSE_BODY: getResponseBodyPath,
      STUB_PROTECTION_RESPONSE_BODY: protectionResponseBodyPath,
      STUB_OPEN_PULL_REQUEST_CHECK_RUNS_JSON: openPullRequestCheckRunsPath,
      STUB_DEPENDABOT_PULL_REQUESTS_JSON: dependabotPullRequestsPath,
      STUB_GH_API_LOG: ghApiLogPath,
      STUB_ORGANIZATION_NAME: organizationName,
      STUB_PLAN_GATED_REPOSITORIES: planGatedRepositories.join(' '),
      STUB_PLAN_GATED_PUT_REPOSITORIES: planGatedPutRepositories.join(' '),
      STUB_UNPROTECTED_REPOSITORIES: unprotectedRepositories.join(' '),
      STUB_SERVER_ERROR_REPOSITORIES: serverErrorRepositories.join(' '),
      STUB_SERVER_ERROR_METHODS: serverErrorMethods.join(' '),
      STUB_GH_PULLS_LISTING_FAILURE_REPOSITORIES:
        pullRequestListingFailureRepositories.join(' '),
      STUB_REPOSITORY_VARIABLES_JSON: repositoryVariablesPath,
      STUB_OPEN_PULL_REQUEST_UPDATED_AT_JSON: openPullRequestUpdatedAtPath,
      STUB_COMMON_WORKFLOW_ERROR_REPOSITORIES:
        commonWorkflowErrorRepositories.join(' '),
      STUB_REPOSITORIES_WITH_COMMON_WORKFLOW:
        repositoriesWithCommonWorkflow.join(' '),
      STUB_COMMON_FILE_PULL_REQUEST_INDEXES_JSON:
        commonFilePullRequestIndexesPath,
      GITHUB_WORKSPACE: repositoryRoot,
    },
  });

  const requests: RecordedRequest[] = fs
    .readFileSync(curlLogPath, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map(parseRecordedRequest);

  return {
    status: outcome.status,
    output: `${outcome.stdout}${outcome.stderr}`,
    requests,
    readOnlyEndpoints: fs
      .readFileSync(ghApiLogPath, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0),
    ghCalls: fs
      .readFileSync(ghCallLogPath, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0)
      .map(parseGhCall),
  };
};

const runStepScriptsExpectingSuccess = (
  request: StepRunRequest,
): StepRunResult => {
  const result = runStepScripts(request);
  expect(result.output).not.toContain('unexpected gh invocation');
  expect(result.status).toBe(0);
  return result;
};

const runStepScriptsExpectingFailure = (
  request: StepRunRequest,
): StepRunResult => {
  const result = runStepScripts(request);
  expect(result.output).not.toContain('unexpected gh invocation');
  expect(result.status).not.toBe(0);
  return result;
};

const requestPayload = (request: RecordedRequest): unknown => {
  expect(request.data).not.toBe('');
  return JSON.parse(request.data);
};

const writeRequests = (result: StepRunResult): RecordedRequest[] =>
  result.requests.filter((request) => request.method !== 'GET');

const requestSummaries = (result: StepRunResult): string[] =>
  result.requests.map((request) => `${request.method} ${request.url}`);

const helperStepName = 'Prepare rate-limit-aware admin API helper';
const mergeSettingsStepName = 'Update repository settings for all repositories';
const branchProtectionStepName =
  'Update branch protection settings for all repositories';
const rulesetStepName =
  'Create or update Copilot code review ruleset for all repositories';
const dependabotSecurityUpdateDisablementStepName =
  'Disable Dependabot security updates and close its pull requests for all repositories';
const renovatePullRequestClosureStepName =
  'Close Renovate pull requests for all repositories';

const shellVariableAssignment = (
  stepName: string,
  variableName: string,
): string => {
  const assignment = new RegExp(`^${variableName}="([^"]*)"$`, 'm').exec(
    extractRunScript(stepName),
  );
  if (assignment === null) {
    throw new Error(
      `the ${stepName} step assigns no shell variable named ${variableName}`,
    );
  }
  return assignment[1];
};

const protectionUrl = (repositoryName: string, branchName: string): string =>
  `https://api.github.com/repos/${organizationName}/${repositoryName}/branches/${branchName}/protection`;

const repositoryUrl = (repositoryName: string): string =>
  `https://api.github.com/repos/${organizationName}/${repositoryName}`;

const rulesetsUrl = (repositoryName: string): string =>
  `${repositoryUrl(repositoryName)}/rulesets`;

const automatedSecurityFixesUrl = (repositoryName: string): string =>
  `${repositoryUrl(repositoryName)}/automated-security-fixes`;

const pullRequestUrl = (repositoryName: string, number: number): string =>
  `${repositoryUrl(repositoryName)}/pulls/${number}`;

const expectedMergeSettingsPayload = {
  delete_branch_on_merge: true,
  allow_auto_merge: true,
  allow_merge_commit: false,
  allow_rebase_merge: false,
  allow_squash_merge: true,
};

const expectedBranchProtectionPayload = {
  required_status_checks: {
    strict: false,
    contexts: ['umino-job'],
  },
  enforce_admins: false,
  required_pull_request_reviews: {
    required_approving_review_count: 0,
    require_code_owner_reviews: false,
  },
  restrictions: null,
  required_linear_history: false,
  allow_force_pushes: false,
  allow_deletions: false,
  required_conversation_resolution: true,
};

const expectedRulesetPayload = {
  name: 'copilot-code-review',
  target: 'branch',
  enforcement: 'active',
  conditions: {
    ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] },
  },
  rules: [
    {
      type: 'copilot_code_review',
      parameters: {
        review_draft_pull_requests: false,
        review_on_push: true,
      },
    },
  ],
};

const mainDefaultBranchRepository: RepositoryListEntry = {
  name: 'repositories-management',
  isArchived: false,
  isPrivate: false,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};
const masterDefaultBranchRepository: RepositoryListEntry = {
  name: 'repository-with-master-default-branch',
  isArchived: false,
  isPrivate: false,
  isFork: false,
  defaultBranchRef: { name: 'master' },
};
const upstreamTrackingForkRepository: RepositoryListEntry = {
  name: 'deepmerge-yaml',
  isArchived: false,
  isPrivate: false,
  isFork: true,
  defaultBranchRef: { name: 'master' },
};
const privateForkRepository: RepositoryListEntry = {
  name: 'private-fork-repository',
  isArchived: false,
  isPrivate: true,
  isFork: true,
  defaultBranchRef: { name: 'main' },
};
const privateNonForkRepository: RepositoryListEntry = {
  name: 'private-non-fork-repository',
  isArchived: false,
  isPrivate: true,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};
const publicForkRepository: RepositoryListEntry = {
  name: 'zod-to-entity-definitions',
  isArchived: false,
  isPrivate: false,
  isFork: true,
  defaultBranchRef: { name: 'main' },
};
const rulesetProtectedRepository: RepositoryListEntry = {
  name: 'termux-app',
  isArchived: false,
  isPrivate: false,
  isFork: true,
  defaultBranchRef: { name: 'main' },
};
const missingStatusCheckContextRepository: RepositoryListEntry = {
  name: 'repository-missing-required-status-checks',
  isArchived: false,
  isPrivate: true,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};
const adminApiForbiddenRepository: RepositoryListEntry = {
  name: 'aburakayaz-apollo',
  isArchived: false,
  isPrivate: true,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};
const twoRepositories: RepositoryListEntry[] = [
  mainDefaultBranchRepository,
  masterDefaultBranchRepository,
];
const liveBranchProtectionPayloadContexts = (): string[] => {
  const match = /BRANCH_PROTECTION_PAYLOAD='([^']*)'/.exec(workflowContent);
  if (match === null) {
    throw new Error(
      'the workflow declares no BRANCH_PROTECTION_PAYLOAD assignment',
    );
  }
  const payload: unknown = JSON.parse(match[1]);
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('required_status_checks' in payload) ||
    typeof payload.required_status_checks !== 'object' ||
    payload.required_status_checks === null ||
    !('contexts' in payload.required_status_checks) ||
    !Array.isArray(payload.required_status_checks.contexts) ||
    !payload.required_status_checks.contexts.every(
      (context) => typeof context === 'string',
    )
  ) {
    throw new Error(
      'BRANCH_PROTECTION_PAYLOAD declares no required_status_checks.contexts string array',
    );
  }
  return payload.required_status_checks.contexts;
};

const requiredStatusCheckContexts = liveBranchProtectionPayloadContexts();

describe('repository-config admin API credential', () => {
  test('merge settings requests authenticate with the App token', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, mergeSettingsStepName],
      repositories: twoRepositories,
    });
    expect(result.requests).toHaveLength(2);
    expect(result.requests.map((request) => request.authorization)).toEqual([
      `token ${appTokenCredential}`,
      `token ${appTokenCredential}`,
    ]);
  });

  test('branch protection requests authenticate with the App token', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: twoRepositories,
    });
    expect(writeRequests(result)).toHaveLength(2);
    for (const request of result.requests) {
      expect(request.authorization).toBe(`token ${appTokenCredential}`);
    }
  });

  test('ruleset requests authenticate with the App token', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, rulesetStepName],
      repositories: twoRepositories,
    });
    expect(result.requests).toHaveLength(4);
    for (const request of result.requests) {
      expect(request.authorization).toBe(`token ${appTokenCredential}`);
    }
  });

  test('Dependabot security update disablement requests authenticate with the App token', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, dependabotSecurityUpdateDisablementStepName],
      repositories: [mainDefaultBranchRepository],
      dependabotPullRequests: {
        [mainDefaultBranchRepository.name]: [
          { number: 41, login: 'dependabot[bot]' },
        ],
      },
    });
    expect(requestSummaries(result)).toEqual([
      `DELETE ${automatedSecurityFixesUrl(mainDefaultBranchRepository.name)}`,
      `PATCH ${pullRequestUrl(mainDefaultBranchRepository.name, 41)}`,
    ]);
    for (const request of result.requests) {
      expect(request.authorization).toBe(`token ${appTokenCredential}`);
    }
  });

  test('Renovate pull request closure requests authenticate with the App token', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, renovatePullRequestClosureStepName],
      repositories: [mainDefaultBranchRepository],
      dependabotPullRequests: {
        [mainDefaultBranchRepository.name]: [
          { number: 61, login: 'renovate[bot]' },
        ],
      },
    });
    expect(requestSummaries(result)).toEqual([
      `PATCH ${pullRequestUrl(mainDefaultBranchRepository.name, 61)}`,
    ]);
    for (const request of result.requests) {
      expect(request.authorization).toBe(`token ${appTokenCredential}`);
    }
  });

  test('the repository-config job-level env block references no secrets.GH_TOKEN', () => {
    expect(
      Object.values(
        jobLevelEnvironmentReferences(repositoryConfigJobName),
      ).filter((reference) => reference.includes('secrets.GH_TOKEN')),
    ).toEqual([]);
  });
});

const dependencyApprovalJobName = 'dependency-pull-request-approval';
const dependencyApprovalStepName = 'Approve dependency update pull requests';
const dependencyApprovalRepository: RepositoryListEntry = {
  name: 'repository-with-common-update-pr',
  isArchived: false,
  isPrivate: false,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};

const runDependencyApprovalStep = (): StepRunResult =>
  runStepScriptsExpectingSuccess({
    jobName: dependencyApprovalJobName,
    stepNames: [dependencyApprovalStepName],
    repositories: [dependencyApprovalRepository],
    dependabotPullRequests: {
      [dependencyApprovalRepository.name]: [
        {
          number: 0,
          login: 'hs-bot-gh-app[bot]',
          htmlUrl: `https://github.com/${organizationName}/${dependencyApprovalRepository.name}/pull/0`,
          headRef: 'project-common/update-common-files-20261213012807',
          headSha: `${dependencyApprovalRepository.name}-pull-request-0`,
          headRepository: `${organizationName}/${dependencyApprovalRepository.name}`,
        },
      ],
    },
    openPullRequestCheckRuns: {
      [dependencyApprovalRepository.name]: [['passing-check']],
    },
  });

describe('dependency-pull-request-approval credentials', () => {
  test('the check-run state read authenticates with the App token', () => {
    const checkRunCalls = runDependencyApprovalStep().ghCalls.filter((call) =>
      call.args.some((argument) => argument.includes('/check-runs')),
    );
    expect(checkRunCalls).toHaveLength(1);
    expect(checkRunCalls[0].token).toBe(appTokenCredential);
  });

  test('the approve and merge calls authenticate with the owner token', () => {
    const pullRequestCalls = runDependencyApprovalStep().ghCalls.filter(
      (call) => call.args[0] === 'pr',
    );
    expect(
      pullRequestCalls.map((call) => call.args.slice(0, 2).join(' ')),
    ).toEqual(['pr review', 'pr merge']);
    for (const call of pullRequestCalls) {
      expect(call.token).toBe(patCredential);
    }
  });
});

const secretsSyncJobName = 'secrets-sync';
const secretsSyncStepName =
  'Upsert hs-bot-gh-ap App credentials to all non-archived repos';
const secretsSyncRepository: RepositoryListEntry = {
  name: 'repository-receiving-secrets',
  isArchived: false,
  isPrivate: false,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};

const runSecretsSyncStep = (): StepRunResult =>
  runStepScriptsExpectingSuccess({
    jobName: secretsSyncJobName,
    stepNames: [secretsSyncStepName],
    repositories: [secretsSyncRepository],
  });

const dependabotSecretCalls = (result: StepRunResult): GhCall[] =>
  result.ghCalls.filter(
    (call) =>
      call.args[0] === 'secret' &&
      call.args.includes('--app') &&
      call.args.includes('dependabot'),
  );

describe('secrets-sync Dependabot secret writes', () => {
  test('the Dependabot HS_BOT_GH_AP writes authenticate with the App token', () => {
    const hsBotCalls = dependabotSecretCalls(runSecretsSyncStep()).filter(
      (call) => call.args[2].startsWith('HS_BOT_GH_AP_'),
    );
    expect(hsBotCalls.map((call) => call.args[2])).toEqual([
      'HS_BOT_GH_AP_APP_ID',
      'HS_BOT_GH_AP_CLIENT_ID',
      'HS_BOT_GH_AP_PRIVATE_KEY',
    ]);
    for (const call of hsBotCalls) {
      expect(call.token).toBe(appTokenCredential);
    }
  });

  test('the Dependabot GH_TOKEN copy carries the owner token value and authenticates with the App token', () => {
    const copyCalls = dependabotSecretCalls(runSecretsSyncStep()).filter(
      (call) => call.args[2] === 'GH_TOKEN',
    );
    expect(copyCalls).toHaveLength(1);
    const bodyFlagIndex = copyCalls[0].args.indexOf('--body');
    expect(copyCalls[0].args[bodyFlagIndex + 1]).toBe(patCredential);
    expect(copyCalls[0].token).toBe(appTokenCredential);
  });
});

describe('repository-config admin API request payloads', () => {
  test('merge settings requests write squash-only merge settings', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, mergeSettingsStepName],
      repositories: twoRepositories,
    });
    expect(
      result.requests.map((request) => ({
        method: request.method,
        url: request.url,
        payload: requestPayload(request),
      })),
    ).toEqual([
      {
        method: 'PATCH',
        url: repositoryUrl('repositories-management'),
        payload: expectedMergeSettingsPayload,
      },
      {
        method: 'PATCH',
        url: repositoryUrl(masterDefaultBranchRepository.name),
        payload: expectedMergeSettingsPayload,
      },
    ]);
  });

  test('branch protection requests write the review, force-push and conversation rules', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: twoRepositories,
    });
    expect(
      writeRequests(result).map((request) => ({
        method: request.method,
        url: request.url,
        payload: requestPayload(request),
      })),
    ).toEqual([
      {
        method: 'PUT',
        url: protectionUrl('repositories-management', 'main'),
        payload: expectedBranchProtectionPayload,
      },
      {
        method: 'PUT',
        url: protectionUrl(masterDefaultBranchRepository.name, 'master'),
        payload: expectedBranchProtectionPayload,
      },
    ]);
  });

  test('ruleset creation writes the active Copilot code review ruleset', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, rulesetStepName],
      repositories: [mainDefaultBranchRepository],
    });
    expect(
      result.requests.map((request) => ({
        method: request.method,
        url: request.url,
        data: request.data,
      })),
    ).toEqual([
      {
        method: 'GET',
        url: rulesetsUrl('repositories-management'),
        data: '',
      },
      {
        method: 'POST',
        url: rulesetsUrl('repositories-management'),
        data: result.requests[1].data,
      },
    ]);
    expect(requestPayload(result.requests[1])).toEqual(expectedRulesetPayload);
  });

  test('ruleset update writes the active Copilot code review ruleset to the existing ruleset id', () => {
    const existingRulesetId = 4242;
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, rulesetStepName],
      repositories: [mainDefaultBranchRepository],
      getResponseBody: JSON.stringify([
        { id: existingRulesetId, name: 'copilot-code-review' },
        { id: 7, name: 'unrelated-ruleset' },
      ]),
    });
    expect(result.requests.map((request) => request.method)).toEqual([
      'GET',
      'PUT',
    ]);
    expect(result.requests[1].url).toBe(
      `${rulesetsUrl('repositories-management')}/${existingRulesetId}`,
    );
    expect(requestPayload(result.requests[1])).toEqual(expectedRulesetPayload);
  });
});

describe('repository-config branch protection target branch', () => {
  test('protects the actual default branch of every repository', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: twoRepositories,
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl('repositories-management', 'main'),
      protectionUrl(masterDefaultBranchRepository.name, 'master'),
    ]);
  });

  test('protects the master branch of a repository whose default branch is master', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [masterDefaultBranchRepository],
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(masterDefaultBranchRepository.name, 'master'),
    ]);
  });

  test('fails loudly when a repository default branch cannot be resolved, after protecting the remaining repositories', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [
        {
          name: 'freshly-created-repository',
          isArchived: false,
          isPrivate: false,
          isFork: false,
          defaultBranchRef: null,
        },
        masterDefaultBranchRepository,
      ],
    });
    expect(result.output).toContain(
      'WARNING: could not resolve default branch for freshly-created-repository',
    );
    expect(result.output).toContain('  - freshly-created-repository');
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(masterDefaultBranchRepository.name, 'master'),
    ]);
  });

  test('leaves archived and test- repositories unprotected', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [
        {
          name: 'test-sandbox',
          isArchived: false,
          isPrivate: false,
          isFork: false,
          defaultBranchRef: { name: 'main' },
        },
        {
          name: 'retired-repository',
          isArchived: true,
          isPrivate: false,
          isFork: false,
          defaultBranchRef: { name: 'main' },
        },
        masterDefaultBranchRepository,
      ],
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(masterDefaultBranchRepository.name, 'master'),
    ]);
  });
});

describe('repository-config fault tolerance across the fleet', () => {
  test('merge settings continues past a failing repository and fails the step afterwards', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, mergeSettingsStepName],
      repositories: [
        privateNonForkRepository,
        mainDefaultBranchRepository,
        publicForkRepository,
      ],
      serverErrorRepositories: [
        privateNonForkRepository.name,
        publicForkRepository.name,
      ],
    });
    expect(result.requests.map((request) => request.url)).toEqual([
      repositoryUrl(privateNonForkRepository.name),
      repositoryUrl(mainDefaultBranchRepository.name),
      repositoryUrl(publicForkRepository.name),
    ]);
    expect(result.output).toContain(
      `Squash-only merge settings updated for ${mainDefaultBranchRepository.name}`,
    );
    expect(result.output).not.toContain(
      `Squash-only merge settings updated for ${privateNonForkRepository.name}`,
    );
    expect(result.output).not.toContain(
      `Squash-only merge settings updated for ${publicForkRepository.name}`,
    );
    expect(result.output).toContain(`  - ${privateNonForkRepository.name}`);
    expect(result.output).toContain(`  - ${publicForkRepository.name}`);
  });

  test('branch protection continues past a failing repository and fails the step afterwards', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [privateNonForkRepository, masterDefaultBranchRepository],
      serverErrorRepositories: [privateNonForkRepository.name],
    });
    expect(requestSummaries(result)).toEqual([
      `GET ${protectionUrl(privateNonForkRepository.name, 'main')}`,
      `GET ${protectionUrl(masterDefaultBranchRepository.name, 'master')}`,
      `PUT ${protectionUrl(masterDefaultBranchRepository.name, 'master')}`,
    ]);
    expect(result.output).toContain(
      `Branch protection settings updated for ${masterDefaultBranchRepository.name}`,
    );
    expect(result.output).not.toContain(
      `Branch protection settings updated for ${privateNonForkRepository.name}`,
    );
    expect(result.output).toContain(`  - ${privateNonForkRepository.name}`);
  });

  test('ruleset configuration continues past a failing repository and fails the step afterwards', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, rulesetStepName],
      repositories: [privateNonForkRepository, mainDefaultBranchRepository],
      serverErrorRepositories: [privateNonForkRepository.name],
    });
    expect(result.requests.map((request) => request.url)).toEqual([
      rulesetsUrl(privateNonForkRepository.name),
      rulesetsUrl(mainDefaultBranchRepository.name),
      rulesetsUrl(mainDefaultBranchRepository.name),
    ]);
    expect(result.output).toContain(
      `Copilot code review ruleset configured for ${mainDefaultBranchRepository.name}`,
    );
    expect(result.output).not.toContain(
      `Copilot code review ruleset configured for ${privateNonForkRepository.name}`,
    );
    expect(result.output).toContain(`  - ${privateNonForkRepository.name}`);
  });

  test('a failing ruleset write on an existing ruleset is aggregated rather than aborting the loop', () => {
    const existingRulesetId = 4242;
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, rulesetStepName],
      repositories: [privateNonForkRepository, mainDefaultBranchRepository],
      getResponseBody: JSON.stringify([
        { id: existingRulesetId, name: 'copilot-code-review' },
      ]),
      serverErrorRepositories: [privateNonForkRepository.name],
      serverErrorMethods: ['PUT'],
    });
    expect(result.requests.map((request) => request.method)).toEqual([
      'GET',
      'PUT',
      'GET',
      'PUT',
    ]);
    expect(result.output).toContain(
      `Copilot code review ruleset configured for ${mainDefaultBranchRepository.name}`,
    );
    expect(result.output).toContain(`  - ${privateNonForkRepository.name}`);
  });
});

describe('repository-config expected skips that can never succeed', () => {
  test('a private fork refused with the plan restriction is skipped and the step still succeeds', () => {
    for (const stepName of [
      mergeSettingsStepName,
      branchProtectionStepName,
      rulesetStepName,
    ]) {
      const result = runStepScriptsExpectingSuccess({
        stepNames: [helperStepName, stepName],
        repositories: [privateForkRepository, mainDefaultBranchRepository],
        planGatedRepositories: [privateForkRepository.name],
      });
      expect(result.output).toContain(
        `EXPECTED SKIP: ${privateForkRepository.name} is a private fork`,
      );
      expect(
        result.requests.some((request) =>
          request.url.includes(`/${mainDefaultBranchRepository.name}`),
        ),
      ).toBe(true);
    }
  });

  test('a private non-fork refused with the same plan restriction body still fails the step', () => {
    for (const stepName of [
      mergeSettingsStepName,
      branchProtectionStepName,
      rulesetStepName,
    ]) {
      const result = runStepScriptsExpectingFailure({
        stepNames: [helperStepName, stepName],
        repositories: [privateNonForkRepository],
        planGatedRepositories: [privateNonForkRepository.name],
      });
      expect(result.output).toContain(planRestrictionResponseBody);
      expect(result.output).not.toContain('EXPECTED SKIP');
      expect(result.output).toContain(`  - ${privateNonForkRepository.name}`);
    }
  });

  test('a public fork refused with the same plan restriction body still fails the step', () => {
    for (const stepName of [
      mergeSettingsStepName,
      branchProtectionStepName,
      rulesetStepName,
    ]) {
      const result = runStepScriptsExpectingFailure({
        stepNames: [helperStepName, stepName],
        repositories: [publicForkRepository],
        planGatedRepositories: [publicForkRepository.name],
      });
      expect(result.output).not.toContain('EXPECTED SKIP');
      expect(result.output).toContain(`  - ${publicForkRepository.name}`);
    }
  });

  test('a private fork failing for any reason other than the plan restriction still fails the step', () => {
    for (const stepName of [
      mergeSettingsStepName,
      branchProtectionStepName,
      rulesetStepName,
    ]) {
      const result = runStepScriptsExpectingFailure({
        stepNames: [helperStepName, stepName],
        repositories: [privateForkRepository],
        serverErrorRepositories: [privateForkRepository.name],
      });
      expect(result.output).not.toContain('EXPECTED SKIP');
      expect(result.output).toContain(`  - ${privateForkRepository.name}`);
    }
  });

  test('both named branch protection exceptions are skipped for their own stated reason while the rest of the fleet is protected', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [
        rulesetProtectedRepository,
        upstreamTrackingForkRepository,
        mainDefaultBranchRepository,
      ],
    });
    expect(result.output).toContain(
      `EXPECTED SKIP: ${rulesetProtectedRepository.name} guards its default branch with a repository ruleset instead of classic branch protection`,
    );
    expect(result.output).toContain(
      `EXPECTED SKIP: ${upstreamTrackingForkRepository.name} tracks an upstream project instead of being developed here`,
    );
    expect(requestSummaries(result)).toEqual([
      `GET ${protectionUrl(mainDefaultBranchRepository.name, 'main')}`,
      `PUT ${protectionUrl(mainDefaultBranchRepository.name, 'main')}`,
    ]);
  });

  test('both named branch protection exceptions are still configured by the ruleset step', () => {
    for (const repository of [
      rulesetProtectedRepository,
      upstreamTrackingForkRepository,
    ]) {
      const result = runStepScriptsExpectingSuccess({
        stepNames: [helperStepName, rulesetStepName],
        repositories: [repository],
      });
      expect(result.output).not.toContain('EXPECTED SKIP');
      expect(result.requests.map((request) => request.url)).toEqual([
        rulesetsUrl(repository.name),
        rulesetsUrl(repository.name),
      ]);
    }
  });

  test('the branch protection exception lists name exactly the documented repositories', () => {
    expect(
      shellVariableAssignment(
        branchProtectionStepName,
        'RULESET_PROTECTED_REPOSITORIES',
      ),
    ).toBe(rulesetProtectedRepository.name);
    expect(
      shellVariableAssignment(
        branchProtectionStepName,
        'UPSTREAM_TRACKING_FORK_REPOSITORIES',
      ),
    ).toBe(upstreamTrackingForkRepository.name);
    expect(
      shellVariableAssignment(
        branchProtectionStepName,
        'ADMIN_API_FORBIDDEN_REPOSITORIES',
      ),
    ).toBe('aburakayaz-apollo aburakayaz-artemis aburakayaz-artemis-data');
  });

  test('an admin-api-forbidden repository is expected-skip in the branch protection step while the rest of the fleet is protected', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [adminApiForbiddenRepository, mainDefaultBranchRepository],
    });
    expect(result.output).toContain(
      `EXPECTED SKIP: ${adminApiForbiddenRepository.name} is excluded from branch protection configuration because the admin API permanently refuses these operations for it`,
    );
    expect(requestSummaries(result)).toEqual([
      `GET ${protectionUrl(mainDefaultBranchRepository.name, 'main')}`,
      `PUT ${protectionUrl(mainDefaultBranchRepository.name, 'main')}`,
    ]);
  });

  test('an admin-api-forbidden repository is expected-skip in the ruleset step while the rest of the fleet is configured', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, rulesetStepName],
      repositories: [adminApiForbiddenRepository, mainDefaultBranchRepository],
    });
    expect(result.output).toContain(
      `EXPECTED SKIP: ${adminApiForbiddenRepository.name} is excluded from Copilot code review ruleset configuration because the admin API permanently refuses these operations for it`,
    );
    expect(requestSummaries(result)).toEqual([
      `GET ${rulesetsUrl(mainDefaultBranchRepository.name)}`,
      `POST ${rulesetsUrl(mainDefaultBranchRepository.name)}`,
    ]);
  });

  test('a public fork that is on neither exception list still fails the step when its protection request fails', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [publicForkRepository],
      serverErrorRepositories: [publicForkRepository.name],
    });
    expect(result.output).not.toContain('EXPECTED SKIP');
    expect(result.output).toContain(`  - ${publicForkRepository.name}`);
  });

  test('a repository that does not report the required status check contexts is warned but the step still succeeds', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [
        missingStatusCheckContextRepository,
        mainDefaultBranchRepository,
      ],
      unprotectedRepositories: [missingStatusCheckContextRepository.name],
      openPullRequestCheckRuns: {
        [missingStatusCheckContextRepository.name]: [['build-and-test']],
      },
    });
    expect(result.output).not.toContain('EXPECTED SKIP');
    for (const context of requiredStatusCheckContexts) {
      expect(result.output).toContain(context);
    }
  });
});

const unprotectedRepository: RepositoryListEntry = {
  name: 'repository-without-branch-protection',
  isArchived: false,
  isPrivate: false,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};
const contextsMissingFromOwnContinuousIntegration =
  requiredStatusCheckContexts.slice(0, 2);
const contextsReportedByEveryRepository = requiredStatusCheckContexts.filter(
  (context) => !contextsMissingFromOwnContinuousIntegration.includes(context),
);

describe('repository-config branch protection for a repository with an open common file pull request', () => {
  test('protects when the open common file pull request reports every required context although older open pull requests do not', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [
          ['test'],
          [...requiredStatusCheckContexts, 'test'],
        ],
      },
      commonFilePullRequestIndexes: { [unprotectedRepository.name]: [1] },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(unprotectedRepository.name, 'main'),
    ]);
  });

  test('withholds when the open common file pull request does not report the required contexts', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [['test'], ['test']],
      },
      commonFilePullRequestIndexes: { [unprotectedRepository.name]: [1] },
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `WARNING: ${unprotectedRepository.name} neither already requires nor reports on every open pull request head: ${requiredStatusCheckContexts.join(', ')}`,
    );
  });

  test('withholds when an older open pull request does not report the contexts and no common file pull request is open', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [
          ['test'],
          [...requiredStatusCheckContexts],
        ],
      },
    });
    expect(writeRequests(result)).toEqual([]);
  });
});

describe('repository-config branch protection once the common workflow is on the default branch', () => {
  test('protects when the default branch already has the common workflow although older open pull requests predate it', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [['test'], ['test']],
      },
      repositoriesWithCommonWorkflow: [unprotectedRepository.name],
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(unprotectedRepository.name, 'main'),
    ]);
  });

  test('withholds when the default branch does not have the common workflow and older open pull requests lack the context', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [['test'], ['test']],
      },
    });
    expect(writeRequests(result)).toEqual([]);
  });

  test('withholds and names the failure when the common workflow file cannot be read for a reason other than absence', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [['test']],
      },
      commonWorkflowErrorRepositories: [unprotectedRepository.name],
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `WARNING: could not read the common workflow file of HiromiShikata/${unprotectedRepository.name}: gh: Server Error (HTTP 500)`,
    );
  });

  test('does not exempt other contexts when the common workflow exists', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      repositoryVariables: { [unprotectedRepository.name]: ciVariableEnabled },
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [['test']],
      },
      repositoriesWithCommonWorkflow: [unprotectedRepository.name],
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `neither already requires nor reports on every open pull request head: ci`,
    );
  });
});

describe('repository-config branch protection context-reporting precondition', () => {
  test('protects an unprotected repository whose every open pull request head reports every required context', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [
          [...requiredStatusCheckContexts, 'secret-scan'],
          [...requiredStatusCheckContexts],
        ],
      },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(unprotectedRepository.name, 'main'),
    ]);
  });

  test('withholds protection from an unprotected repository whose open pull request head does not report every required context, names the repository and the contexts, and still protects the rest of the fleet', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository, mainDefaultBranchRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [
          [...contextsReportedByEveryRepository, 'build-and-test'],
        ],
      },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(mainDefaultBranchRepository.name, 'main'),
    ]);
    expect(result.output).toContain(
      `WARNING: not protecting ${unprotectedRepository.name} because requiring a status check context it cannot report would make its every pull request permanently unmergeable`,
    );
    expect(result.output).toContain(
      `WARNING: ${unprotectedRepository.name} neither already requires nor reports on every open pull request head: ${contextsMissingFromOwnContinuousIntegration.join(', ')}`,
    );
    expect(result.output).not.toContain('EXPECTED SKIP');
  });

  test('one open pull request head that does not report a required context is enough to withhold protection even when another head reports all of them', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [
          [...requiredStatusCheckContexts],
          [...contextsReportedByEveryRepository, 'build-and-test'],
        ],
      },
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `WARNING: ${unprotectedRepository.name} neither already requires nor reports on every open pull request head: ${contextsMissingFromOwnContinuousIntegration.join(', ')}`,
    );
  });

  test('withholds protection from an unprotected repository that has no open pull request to establish what it reports', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `WARNING: ${unprotectedRepository.name} neither already requires nor reports on every open pull request head: ${requiredStatusCheckContexts.join(', ')}`,
    );
  });

  test('a repository that already requires every context is protected without measuring its pull requests', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [mainDefaultBranchRepository],
      openPullRequestCheckRuns: {
        [mainDefaultBranchRepository.name]: [['build-and-test']],
      },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(mainDefaultBranchRepository.name, 'main'),
    ]);
    expect(
      result.readOnlyEndpoints.filter(
        (endpoint) => !endpoint.includes('/actions/variables/'),
      ),
    ).toEqual([]);
  });

  test('a repository that already requires only some contexts must report the remaining ones on every open pull request head', () => {
    const alreadyProtectedRepository = mainDefaultBranchRepository;
    const withheld = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [alreadyProtectedRepository],
      alreadyRequiredContexts: contextsReportedByEveryRepository,
      openPullRequestCheckRuns: {
        [alreadyProtectedRepository.name]: [['build-and-test']],
      },
    });
    expect(writeRequests(withheld)).toEqual([]);
    expect(withheld.output).toContain(
      `WARNING: ${alreadyProtectedRepository.name} neither already requires nor reports on every open pull request head: ${contextsMissingFromOwnContinuousIntegration.join(', ')}`,
    );
    const protected_ = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [alreadyProtectedRepository],
      alreadyRequiredContexts: contextsReportedByEveryRepository,
      openPullRequestCheckRuns: {
        [alreadyProtectedRepository.name]: [
          contextsMissingFromOwnContinuousIntegration,
        ],
      },
    });
    expect(writeRequests(protected_).map((request) => request.url)).toEqual([
      protectionUrl(alreadyProtectedRepository.name, 'main'),
    ]);
  });

  test('the precondition reads the existing protection of every repository exactly once', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: twoRepositories,
    });
    expect(requestSummaries(result)).toEqual([
      `GET ${protectionUrl(mainDefaultBranchRepository.name, 'main')}`,
      `PUT ${protectionUrl(mainDefaultBranchRepository.name, 'main')}`,
      `GET ${protectionUrl(masterDefaultBranchRepository.name, 'master')}`,
      `PUT ${protectionUrl(masterDefaultBranchRepository.name, 'master')}`,
    ]);
  });

  test('every provable repository still receives its protection write when an unprovable one precedes it in the fleet', () => {
    const provableRepositories: RepositoryListEntry[] = [
      'first-provable-repository',
      'second-provable-repository',
      'third-provable-repository',
    ].map((name) => ({
      name,
      isArchived: false,
      isPrivate: false,
      isFork: false,
      defaultBranchRef: { name: 'main' },
    }));
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository, ...provableRepositories],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [
          [...contextsReportedByEveryRepository, 'build-and-test'],
        ],
      },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual(
      provableRepositories.map((repository) =>
        protectionUrl(repository.name, 'main'),
      ),
    );
    const lastWriteConfirmation = result.output.lastIndexOf(
      `Branch protection settings updated for ${provableRepositories[2].name}`,
    );
    const countReport = result.output.indexOf(
      'Configured 3 of 4 repositories for branch protection',
    );
    expect(lastWriteConfirmation).toBeGreaterThanOrEqual(0);
    expect(countReport).toBeGreaterThan(lastWriteConfirmation);
  });

  test('a private fork whose existing protection read is refused by the plan gate is skipped without any write', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [privateForkRepository, mainDefaultBranchRepository],
      planGatedRepositories: [privateForkRepository.name],
    });
    expect(result.output).toContain(
      `EXPECTED SKIP: ${privateForkRepository.name} is a private fork`,
    );
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(mainDefaultBranchRepository.name, 'main'),
    ]);
  });
});

describe('repository-config refuses to report success having configured nothing', () => {
  const perRepositoryLoopSteps: [string, string][] = [
    [mergeSettingsStepName, 'merge settings'],
    [branchProtectionStepName, 'branch protection'],
    [rulesetStepName, 'the Copilot code review ruleset'],
  ];

  describe.each(perRepositoryLoopSteps)(
    'step "%s"',
    (stepName, loopSubject) => {
      test('fails when the repository list resolves to zero repositories', () => {
        const result = runStepScriptsExpectingFailure({
          stepNames: [helperStepName, stepName],
          repositories: [],
        });
        expect(result.output).toContain(
          `FATAL: the repository list for ${loopSubject} resolved to zero repositories, so this run configured nothing`,
        );
        expect(result.requests).toEqual([]);
      });

      test('reports how many repositories it configured', () => {
        const result = runStepScriptsExpectingSuccess({
          stepNames: [helperStepName, stepName],
          repositories: twoRepositories,
        });
        expect(result.output).toContain(
          `Configured 2 of 2 repositories for ${loopSubject}`,
        );
      });

      test('fails when every repository in a non-empty list was skipped', () => {
        const result = runStepScriptsExpectingFailure({
          stepNames: [helperStepName, stepName],
          repositories: [privateForkRepository],
          planGatedRepositories: [privateForkRepository.name],
        });
        expect(result.output).toContain(
          `EXPECTED SKIP: ${privateForkRepository.name} is a private fork`,
        );
        expect(result.output).toContain(
          `FATAL: configured zero of 1 repositories for ${loopSubject}, so this run changed nothing`,
        );
      });
    },
  );
});

describe('repository-config shares the fleet loop predicates with every loop', () => {
  const perRepositoryLoopStepNames = [
    mergeSettingsStepName,
    branchProtectionStepName,
    rulesetStepName,
  ];

  describe.each(perRepositoryLoopStepNames)('step "%s"', (stepName) => {
    test('classifies the permanent plan gate refusal through the sourced helper rather than inline', () => {
      const stepBlock = extractStepBlock(stepName);
      expect(stepBlock).toContain('is_permanent_plan_gate_refusal');
      expect(stepBlock).not.toContain('GH_ADMIN_API_FORBIDDEN_EXIT_CODE');
    });

    test('reports the loop outcome through the sourced helper rather than an inline failure block', () => {
      const stepBlock = extractStepBlock(stepName);
      expect(stepBlock).toContain('report_fleet_loop_outcome ');
      expect(stepBlock).not.toContain('for FAILED_REPO in $FAILED_REPOS');
    });

    test('throttles each repository with a bounded sleep well under 30 seconds', () => {
      const stepBlock = extractStepBlock(stepName);
      const sleeps = stepBlock.match(/sleep (\d+)s/g) ?? [];
      expect(sleeps.length).toBeGreaterThan(0);
      for (const sleep of sleeps) {
        const seconds = Number(sleep.replace(/\D/g, ''));
        expect(seconds).toBeGreaterThan(0);
        expect(seconds).toBeLessThanOrEqual(5);
      }
    });
  });

  test('the sourced helper defines the shared plan gate predicate and loop outcome report exactly once', () => {
    const helperBlock = extractStepBlock(helperStepName);
    expect(
      helperBlock.match(/is_permanent_plan_gate_refusal\(\) \{/g),
    ).toHaveLength(1);
    expect(helperBlock.match(/report_fleet_loop_outcome\(\) \{/g)).toHaveLength(
      1,
    );
  });
});

describe('repository-config Dependabot security update disablement', () => {
  const repositoryWithOpenDependabotPullRequests: RepositoryListEntry = {
    name: 'repository-with-dependabot-prs',
    isArchived: false,
    isPrivate: false,
    isFork: false,
    defaultBranchRef: { name: 'main' },
  };
  const repositoryWithNoOpenDependabotPullRequests: RepositoryListEntry = {
    name: 'repository-without-dependabot-prs',
    isArchived: false,
    isPrivate: false,
    isFork: false,
    defaultBranchRef: { name: 'main' },
  };
  const archivedRepositoryWithDependabotPullRequest: RepositoryListEntry = {
    name: 'archived-repository-with-dependabot-pr',
    isArchived: true,
    isPrivate: false,
    isFork: false,
    defaultBranchRef: { name: 'main' },
  };

  test('disables security updates and closes every open Dependabot pull request for every non-archived repository, skipping archived ones and repositories with none open', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, dependabotSecurityUpdateDisablementStepName],
      repositories: [
        repositoryWithOpenDependabotPullRequests,
        repositoryWithNoOpenDependabotPullRequests,
        archivedRepositoryWithDependabotPullRequest,
      ],
      dependabotPullRequests: {
        [repositoryWithOpenDependabotPullRequests.name]: [
          { number: 41, login: 'dependabot[bot]' },
          { number: 42, login: 'dependabot[bot]' },
        ],
        [archivedRepositoryWithDependabotPullRequest.name]: [
          { number: 51, login: 'dependabot[bot]' },
        ],
      },
    });
    expect(
      writeRequests(result).map((request) => ({
        method: request.method,
        url: request.url,
      })),
    ).toEqual([
      {
        method: 'DELETE',
        url: automatedSecurityFixesUrl(
          repositoryWithOpenDependabotPullRequests.name,
        ),
      },
      {
        method: 'PATCH',
        url: pullRequestUrl(repositoryWithOpenDependabotPullRequests.name, 41),
      },
      {
        method: 'PATCH',
        url: pullRequestUrl(repositoryWithOpenDependabotPullRequests.name, 42),
      },
      {
        method: 'DELETE',
        url: automatedSecurityFixesUrl(
          repositoryWithNoOpenDependabotPullRequests.name,
        ),
      },
    ]);
    for (const request of writeRequests(result).filter(
      (request) => request.method === 'PATCH',
    )) {
      expect(requestPayload(request)).toEqual({ state: 'closed' });
    }
    expect(result.output).toContain(
      'Configured 2 of 2 repositories for Dependabot security update disablement',
    );
  });

  test('continues past a repository whose security-fixes disablement fails and fails the step afterwards, without attempting to close its pull requests', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, dependabotSecurityUpdateDisablementStepName],
      repositories: [
        repositoryWithOpenDependabotPullRequests,
        repositoryWithNoOpenDependabotPullRequests,
      ],
      dependabotPullRequests: {
        [repositoryWithOpenDependabotPullRequests.name]: [
          { number: 41, login: 'dependabot[bot]' },
        ],
      },
      serverErrorRepositories: [repositoryWithOpenDependabotPullRequests.name],
      serverErrorMethods: ['DELETE'],
    });
    expect(
      writeRequests(result).some(
        (request) =>
          request.method === 'PATCH' &&
          request.url ===
            pullRequestUrl(repositoryWithOpenDependabotPullRequests.name, 41),
      ),
    ).toBe(false);
    expect(
      writeRequests(result).some(
        (request) =>
          request.method === 'DELETE' &&
          request.url ===
            automatedSecurityFixesUrl(
              repositoryWithNoOpenDependabotPullRequests.name,
            ),
      ),
    ).toBe(true);
    expect(result.output).toContain(
      'Configured 1 of 2 repositories for Dependabot security update disablement',
    );
    expect(result.output).toContain(
      `  - ${repositoryWithOpenDependabotPullRequests.name}`,
    );
  });

  test('fails when the repository list resolves to zero repositories', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, dependabotSecurityUpdateDisablementStepName],
      repositories: [],
    });
    expect(result.output).toContain(
      'FATAL: the repository list for Dependabot security update disablement resolved to zero repositories, so this run configured nothing',
    );
    expect(result.requests).toEqual([]);
  });

  test('continues past a repository whose Dependabot pull request close fails and fails the step afterwards, having already disabled its security fixes', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, dependabotSecurityUpdateDisablementStepName],
      repositories: [
        repositoryWithOpenDependabotPullRequests,
        repositoryWithNoOpenDependabotPullRequests,
      ],
      dependabotPullRequests: {
        [repositoryWithOpenDependabotPullRequests.name]: [
          { number: 41, login: 'dependabot[bot]' },
        ],
      },
      serverErrorRepositories: [repositoryWithOpenDependabotPullRequests.name],
      serverErrorMethods: ['PATCH'],
    });
    expect(
      writeRequests(result).some(
        (request) =>
          request.method === 'DELETE' &&
          request.url ===
            automatedSecurityFixesUrl(
              repositoryWithOpenDependabotPullRequests.name,
            ),
      ),
    ).toBe(true);
    expect(
      writeRequests(result).some(
        (request) =>
          request.method === 'PATCH' &&
          request.url ===
            pullRequestUrl(repositoryWithOpenDependabotPullRequests.name, 41),
      ),
    ).toBe(true);
    expect(
      writeRequests(result).some(
        (request) =>
          request.method === 'DELETE' &&
          request.url ===
            automatedSecurityFixesUrl(
              repositoryWithNoOpenDependabotPullRequests.name,
            ),
      ),
    ).toBe(true);
    expect(result.output).toContain(
      'Configured 1 of 2 repositories for Dependabot security update disablement',
    );
    expect(result.output).toContain(
      `  - ${repositoryWithOpenDependabotPullRequests.name}`,
    );
  });

  test('continues past a repository whose Dependabot pull request listing itself fails, without attempting to close any of its pull requests', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, dependabotSecurityUpdateDisablementStepName],
      repositories: [
        repositoryWithOpenDependabotPullRequests,
        repositoryWithNoOpenDependabotPullRequests,
      ],
      dependabotPullRequests: {
        [repositoryWithOpenDependabotPullRequests.name]: [
          { number: 41, login: 'dependabot[bot]' },
        ],
      },
      pullRequestListingFailureRepositories: [
        repositoryWithOpenDependabotPullRequests.name,
      ],
    });
    expect(
      writeRequests(result).some(
        (request) =>
          request.method === 'DELETE' &&
          request.url ===
            automatedSecurityFixesUrl(
              repositoryWithOpenDependabotPullRequests.name,
            ),
      ),
    ).toBe(true);
    expect(
      writeRequests(result).some((request) => request.method === 'PATCH'),
    ).toBe(false);
    expect(
      writeRequests(result).some(
        (request) =>
          request.method === 'DELETE' &&
          request.url ===
            automatedSecurityFixesUrl(
              repositoryWithNoOpenDependabotPullRequests.name,
            ),
      ),
    ).toBe(true);
    expect(result.output).toContain(
      `WARNING: failed to list Dependabot pull requests for ${repositoryWithOpenDependabotPullRequests.name}`,
    );
    expect(result.output).toContain(
      'Configured 1 of 2 repositories for Dependabot security update disablement',
    );
    expect(result.output).toContain(
      `  - ${repositoryWithOpenDependabotPullRequests.name}`,
    );
  });

  test('the Dependabot security update disablement exception list names exactly the documented repositories', () => {
    expect(
      shellVariableAssignment(
        dependabotSecurityUpdateDisablementStepName,
        'ADMIN_API_FORBIDDEN_REPOSITORIES',
      ),
    ).toBe('aburakayaz-apollo aburakayaz-artemis aburakayaz-artemis-data');
  });

  test('an admin-api-forbidden repository is expected-skip in the Dependabot security update disablement step while the rest of the fleet is configured', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, dependabotSecurityUpdateDisablementStepName],
      repositories: [adminApiForbiddenRepository, mainDefaultBranchRepository],
    });
    expect(result.output).toContain(
      `EXPECTED SKIP: ${adminApiForbiddenRepository.name} is excluded from Dependabot security update disablement because the admin API permanently refuses these operations for it`,
    );
    expect(
      writeRequests(result).map((request) => ({
        method: request.method,
        url: request.url,
      })),
    ).toEqual([
      {
        method: 'DELETE',
        url: automatedSecurityFixesUrl(mainDefaultBranchRepository.name),
      },
    ]);
    expect(result.output).toContain(
      'Configured 1 of 2 repositories for Dependabot security update disablement',
    );
  });
});

describe('repository-config Renovate pull request closure', () => {
  const repositoryWithOpenRenovatePullRequests: RepositoryListEntry = {
    name: 'repository-with-renovate-prs',
    isArchived: false,
    isPrivate: false,
    isFork: false,
    defaultBranchRef: { name: 'main' },
  };
  const repositoryWithNoOpenRenovatePullRequests: RepositoryListEntry = {
    name: 'repository-without-renovate-prs',
    isArchived: false,
    isPrivate: false,
    isFork: false,
    defaultBranchRef: { name: 'main' },
  };
  const archivedRepositoryWithRenovatePullRequest: RepositoryListEntry = {
    name: 'archived-repository-with-renovate-pr',
    isArchived: true,
    isPrivate: false,
    isFork: false,
    defaultBranchRef: { name: 'main' },
  };

  test('closes every open Renovate pull request directly via the API for every non-archived repository, skipping archived ones, repositories with none open, and issuing no Dependabot-only security-fixes call', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, renovatePullRequestClosureStepName],
      repositories: [
        repositoryWithOpenRenovatePullRequests,
        repositoryWithNoOpenRenovatePullRequests,
        archivedRepositoryWithRenovatePullRequest,
      ],
      dependabotPullRequests: {
        [repositoryWithOpenRenovatePullRequests.name]: [
          { number: 61, login: 'renovate[bot]' },
          { number: 62, login: 'renovate[bot]' },
        ],
        [archivedRepositoryWithRenovatePullRequest.name]: [
          { number: 71, login: 'renovate[bot]' },
        ],
      },
    });
    expect(
      writeRequests(result).map((request) => ({
        method: request.method,
        url: request.url,
      })),
    ).toEqual([
      {
        method: 'PATCH',
        url: pullRequestUrl(repositoryWithOpenRenovatePullRequests.name, 61),
      },
      {
        method: 'PATCH',
        url: pullRequestUrl(repositoryWithOpenRenovatePullRequests.name, 62),
      },
    ]);
    for (const request of writeRequests(result)) {
      expect(requestPayload(request)).toEqual({ state: 'closed' });
    }
    expect(result.output).toContain(
      'Configured 2 of 2 repositories for closing open Renovate pull requests',
    );
  });

  test('counts a repository with no open Renovate pull request as successfully processed, issuing no request for it', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, renovatePullRequestClosureStepName],
      repositories: [repositoryWithNoOpenRenovatePullRequests],
      dependabotPullRequests: {},
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      'Configured 1 of 1 repositories for closing open Renovate pull requests',
    );
  });

  test('fails when the repository list resolves to zero repositories', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, renovatePullRequestClosureStepName],
      repositories: [],
    });
    expect(result.output).toContain(
      'FATAL: the repository list for closing open Renovate pull requests resolved to zero repositories, so this run configured nothing',
    );
    expect(result.requests).toEqual([]);
  });

  test('continues past a repository whose Renovate pull request listing itself fails, without attempting to close any of its pull requests', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, renovatePullRequestClosureStepName],
      repositories: [
        repositoryWithOpenRenovatePullRequests,
        repositoryWithNoOpenRenovatePullRequests,
      ],
      dependabotPullRequests: {
        [repositoryWithOpenRenovatePullRequests.name]: [
          { number: 61, login: 'renovate[bot]' },
        ],
      },
      pullRequestListingFailureRepositories: [
        repositoryWithOpenRenovatePullRequests.name,
      ],
    });
    expect(
      writeRequests(result).some((request) => request.method === 'PATCH'),
    ).toBe(false);
    expect(result.output).toContain(
      `WARNING: failed to list Renovate pull requests for ${repositoryWithOpenRenovatePullRequests.name}`,
    );
    expect(result.output).toContain(
      'Configured 1 of 2 repositories for closing open Renovate pull requests',
    );
    expect(result.output).toContain(
      `  - ${repositoryWithOpenRenovatePullRequests.name}`,
    );
  });

  test('continues past a repository whose Renovate pull request close fails and fails the step afterwards, while still closing pull requests for the remaining repository', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, renovatePullRequestClosureStepName],
      repositories: [
        repositoryWithOpenRenovatePullRequests,
        repositoryWithNoOpenRenovatePullRequests,
      ],
      dependabotPullRequests: {
        [repositoryWithOpenRenovatePullRequests.name]: [
          { number: 61, login: 'renovate[bot]' },
        ],
      },
      serverErrorRepositories: [repositoryWithOpenRenovatePullRequests.name],
      serverErrorMethods: ['PATCH'],
    });
    expect(
      writeRequests(result).some(
        (request) =>
          request.method === 'PATCH' &&
          request.url ===
            pullRequestUrl(repositoryWithOpenRenovatePullRequests.name, 61),
      ),
    ).toBe(true);
    expect(result.output).toContain(
      'Configured 1 of 2 repositories for closing open Renovate pull requests',
    );
    expect(result.output).toContain(
      `  - ${repositoryWithOpenRenovatePullRequests.name}`,
    );
  });
});

const syncStepName = 'Sync Files to All repositories';
const syncOrganizationName = 'example-org';
const syncRepositoryName = 'example-repo';
const createdPullRequestUrl = `https://github.com/${syncOrganizationName}/${syncRepositoryName}/pull/7`;
const workflowOpenedPullRequestUrl = `https://github.com/${syncOrganizationName}/${syncRepositoryName}/pull/3`;
const forkPullRequestUrl = 'https://github.com/outsider/example-repo/pull/9';

const pullRequestResolutionScript = (): string => {
  const stepBlock = extractStepBlock(syncStepName);
  const start = stepBlock.indexOf('EXPECTED_PR_URL_PREFIX=');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = stepBlock.indexOf('\n            cd ..', start);
  expect(end).toBeGreaterThan(start);
  return stepBlock
    .slice(start, end)
    .split('\n')
    .map((line) => line.replace(/^ {12}/, ''))
    .join('\n');
};

const runPullRequestResolution = (
  ghStub: string,
): { status: number; output: string; queuedApprovals: string } => {
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-runner-temp-'));
  const script = [
    'set -e',
    'sleep() { echo "slept $*"; }',
    ghStub,
    `ORG_NAME=${syncOrganizationName}`,
    `REPO=${syncRepositoryName}`,
    'BRANCH_NAME=project-common/update-common-files-20260101000000',
    'DEFAULT_BRANCH=main',
    'APP_TOKEN=app-token',
    `RUNNER_TEMP=${runnerTemp}`,
    'ACTION_LINK=https://example.invalid/actions/runs/1',
    pullRequestResolutionScript(),
  ].join('\n');
  try {
    const outcome = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    const approvalQueuePath = path.join(runnerTemp, 'approve-pr-urls.txt');
    return {
      status: outcome.status === null ? -1 : outcome.status,
      output: `${outcome.stdout}${outcome.stderr}`,
      queuedApprovals: fs.existsSync(approvalQueuePath)
        ? fs.readFileSync(approvalQueuePath, 'utf8')
        : '',
    };
  } finally {
    fs.rmSync(runnerTemp, { recursive: true, force: true });
  }
};

const ghStubCreating = (createdUrl: string): string =>
  [
    'gh() {',
    '  if [ "$1" = "pr" ] && [ "$2" = "create" ]; then',
    `    echo "${createdUrl}"`,
    '    return 0',
    '  fi',
    '  if [ "$1" = "pr" ] && [ "$2" = "list" ]; then',
    '    echo "head-branch lookup was performed" >&2',
    `    echo "${forkPullRequestUrl}"`,
    '    return 0',
    '  fi',
    '  echo "approved $*"',
    '}',
  ].join('\n');

const ghStubFailingToCreateAndListing = (fixture: string): string =>
  [
    'gh() {',
    '  if [ "$1" = "pr" ] && [ "$2" = "create" ]; then',
    '    echo "GraphQL: Resource not accessible by integration (createPullRequest)" >&2',
    '    return 1',
    '  fi',
    '  if [ "$1" = "pr" ] && [ "$2" = "list" ]; then',
    '    JSON_FIELDS=""',
    '    JQ_EXPRESSION=""',
    '    while [ "$#" -gt 0 ]; do',
    '      case "$1" in',
    '        --json) JSON_FIELDS="$2"; shift 2 ;;',
    '        --jq) JQ_EXPRESSION="$2"; shift 2 ;;',
    '        *) shift ;;',
    '      esac',
    '    done',
    `    LISTED=$(printf '%s' '${fixture}' | jq --arg fields "$JSON_FIELDS" -c '($fields | split(",")) as $requested | [.[] | with_entries(select(.key as $key | $requested | index($key)))]' | jq -r "$JQ_EXPRESSION")`,
    '    printf \'%s\\n\' "$LISTED"',
    '    return 0',
    '  fi',
    '  echo "approved $*"',
    '}',
  ].join('\n');

describe('update-repos sync pull request creation and approval', () => {
  test('queues the pull request URL the creation returned for approval without any head-branch lookup', () => {
    const { status, output, queuedApprovals } = runPullRequestResolution(
      ghStubCreating(createdPullRequestUrl),
    );
    expect(status).toBe(0);
    expect(output).toContain(`PR_URL: ${createdPullRequestUrl}`);
    expect(queuedApprovals).toBe(`${createdPullRequestUrl}\n`);
    expect(output).not.toContain('head-branch lookup was performed');
  });

  test('queues nothing for approval when the created pull request URL is not in this account repository', () => {
    const { status, output, queuedApprovals } = runPullRequestResolution(
      ghStubCreating(forkPullRequestUrl),
    );
    expect(status).toBe(0);
    expect(output).toContain(
      `Warning: the created pull request URL for ${syncRepositoryName} is not under https://github.com/${syncOrganizationName}/${syncRepositoryName}/pull/`,
    );
    expect(queuedApprovals).toBe('');
  });

  test('the fallback lookup queues the same-repository pull request for approval and never a fork one', () => {
    const { status, output, queuedApprovals } = runPullRequestResolution(
      ghStubFailingToCreateAndListing(
        `[{"url":"${forkPullRequestUrl}","isCrossRepository":true},{"url":"${workflowOpenedPullRequestUrl}","isCrossRepository":false}]`,
      ),
    );
    expect(status).toBe(0);
    expect(output).toContain(`PR_URL: ${workflowOpenedPullRequestUrl}`);
    expect(queuedApprovals).toBe(`${workflowOpenedPullRequestUrl}\n`);
    expect(output).not.toContain(forkPullRequestUrl);
  });

  test('a fork pull request alone on the head branch leaves nothing queued for approval', () => {
    const { status, output, queuedApprovals } = runPullRequestResolution(
      ghStubFailingToCreateAndListing(
        `[{"url":"${forkPullRequestUrl}","isCrossRepository":true}]`,
      ),
    );
    expect(status).toBe(0);
    expect(output).toContain('No open pull request found to approve');
    expect(queuedApprovals).toBe('');
  });

  test('a failing lookup leaves the pull request unresolved without aborting the repository loop', () => {
    const { status, output, queuedApprovals } = runPullRequestResolution(
      'gh() { echo "gh $*: forced failure" >&2; return 1; }',
    );
    expect(status).toBe(0);
    expect(output).toContain('No open pull request found to approve');
    expect(queuedApprovals).toBe('');
  });

  test('the final retry attempt of the fallback lookup is not followed by a sleep', () => {
    const { status, output, queuedApprovals } = runPullRequestResolution(
      ghStubFailingToCreateAndListing('[]'),
    );
    expect(status).toBe(0);
    expect(output.match(/^slept /gm) ?? []).toHaveLength(2);
    expect(queuedApprovals).toBe('');
    expect(output).toContain('(attempt 3 of 3)');
    expect(output).not.toContain('(attempt 3 of 3); retrying in 10s');
  });
});

const arrayDeclarationScript = (arrayName: string): string => {
  const stepBlock = extractStepBlock(syncStepName);
  const start = stepBlock.indexOf(`${arrayName}=(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = stepBlock.indexOf('\n          for REPO in', start);
  expect(end).toBeGreaterThan(start);
  return stepBlock
    .slice(start, end)
    .split('\n')
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');
};

const runArrayDeclaration = (
  arrayName: string,
): {
  status: number;
  stdout: string;
} => {
  const script = [
    arrayDeclarationScript(arrayName),
    `printf '%s\\n' "\${${arrayName}[@]}"`,
  ].join('\n');
  const outcome = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  return {
    status: outcome.status === null ? -1 : outcome.status,
    stdout: outcome.stdout,
  };
};

const runFilesToSyncArrayDeclaration = (): {
  status: number;
  stdout: string;
} => runArrayDeclaration('FILES_TO_SYNC');

describe('update-repos approval step', () => {
  const approvalStepName = 'Approve synced pull requests';
  const recordingGhStub = 'gh() { echo "gh $*"; }';

  const runApprovalStep = (
    queue: string | null,
    ghStub: string,
  ): { status: number; output: string } => {
    const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-approval-'));
    try {
      if (queue !== null) {
        fs.writeFileSync(path.join(runnerTemp, 'approve-pr-urls.txt'), queue);
      }
      const script = [
        'set -e',
        ghStub,
        `RUNNER_TEMP=${runnerTemp}`,
        extractRunScript(approvalStepName),
      ].join('\n');
      const outcome = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
      return {
        status: outcome.status === null ? -1 : outcome.status,
        output: `${outcome.stdout}${outcome.stderr}`,
      };
    } finally {
      fs.rmSync(runnerTemp, { recursive: true, force: true });
    }
  };

  test('approves each queued pull request URL once and skips blank lines', () => {
    const { status, output } = runApprovalStep(
      `${createdPullRequestUrl}\n\n${workflowOpenedPullRequestUrl}\n`,
      recordingGhStub,
    );
    expect(status).toBe(0);
    expect(output).toContain(`gh pr review --approve ${createdPullRequestUrl}`);
    expect(output).toContain(
      `gh pr review --approve ${workflowOpenedPullRequestUrl}`,
    );
    expect(output.match(/pr review --approve/g)).toHaveLength(2);
  });

  test('makes no approval call when no pull request was queued', () => {
    const { status, output } = runApprovalStep(null, recordingGhStub);
    expect(status).toBe(0);
    expect(output).toContain('No pull requests to approve');
    expect(output).not.toContain('pr review --approve');
  });

  test('a failed approval warns and the remaining queued URLs are still approved', () => {
    const failingForFirstUrlStub = [
      'gh() {',
      '  echo "gh $*"',
      `  case "$*" in *"${createdPullRequestUrl}"*) echo "forced failure" >&2; return 1 ;; esac`,
      '}',
    ].join('\n');
    const { status, output } = runApprovalStep(
      `${createdPullRequestUrl}\n${workflowOpenedPullRequestUrl}\n`,
      failingForFirstUrlStub,
    );
    expect(status).toBe(0);
    expect(output).toContain(
      `Warning: Failed to approve ${createdPullRequestUrl}`,
    );
    expect(output).toContain(
      `gh pr review --approve ${workflowOpenedPullRequestUrl}`,
    );
  });
});

describe('update-repos FILES_TO_SYNC', () => {
  test('.prettierignore is listed in FILES_TO_SYNC', () => {
    const stepBlock = extractStepBlock(syncStepName);
    expect(stepBlock).toContain('".prettierignore"');
  });

  test('reject-bare-issue-number-references.sh is listed in FILES_TO_SYNC', () => {
    const { status, stdout } = runFilesToSyncArrayDeclaration();
    expect(status).toBe(0);
    const syncedFilePaths = stdout.split('\n').filter((line) => line !== '');
    expect(syncedFilePaths).toContain(
      'scripts/reject-bare-issue-number-references.sh',
    );
  });

  test.each([
    'scripts/ci-fetch-check-run-details.sh',
    'scripts/ci-failure-default-branch-upsert-issue.sh',
  ])('%s is listed in FILES_TO_SYNC', (expectedSyncedFilePath) => {
    const { status, stdout } = runFilesToSyncArrayDeclaration();
    expect(status).toBe(0);
    const syncedFilePaths = stdout.split('\n').filter((line) => line !== '');
    expect(syncedFilePaths).toContain(expectedSyncedFilePath);
  });

  test('the synced .prettierignore excludes shell scripts', () => {
    const prettierIgnorePath = path.join(__dirname, '../../../.prettierignore');
    const prettierIgnoreContent = fs.readFileSync(prettierIgnorePath, 'utf8');
    expect(prettierIgnoreContent).toContain('*.sh');
  });

  test('prettier ignores every file delivered by FILES_TO_SYNC', () => {
    const { status, stdout } = runFilesToSyncArrayDeclaration();
    expect(status).toBe(0);
    const syncedFilePaths = stdout.split('\n').filter((line) => line !== '');
    expect(syncedFilePaths.length).toBeGreaterThan(0);
    const prettierBinaryPath = path.join(
      __dirname,
      '../node_modules/.bin/prettier',
    );
    const notIgnoredFilePaths = syncedFilePaths.filter((syncedFilePath) => {
      const outcome = spawnSync(
        prettierBinaryPath,
        [
          '--file-info',
          syncedFilePath,
          '--ignore-path',
          path.join(repositoryRoot, '.prettierignore'),
        ],
        { encoding: 'utf8', cwd: repositoryRoot },
      );
      expect(outcome.status).toBe(0);
      const fileInfo: unknown = JSON.parse(outcome.stdout);
      return !(
        typeof fileInfo === 'object' &&
        fileInfo !== null &&
        'ignored' in fileInfo &&
        fileInfo.ignored === true
      );
    });
    expect(notIgnoredFilePaths).toEqual([]);
  });
  test.each([
    { fileName: 'pnpm-lock.yaml', expectedStatus: 0 },
    { fileName: 'unformatted-control.yaml', expectedStatus: 1 },
  ])(
    'prettier --check on a downstream-style tree with an unformatted $fileName exits $expectedStatus under the synced .prettierignore',
    ({ fileName, expectedStatus }) => {
      const downstreamDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'prettierignore-downstream-'),
      );
      try {
        fs.copyFileSync(
          path.join(repositoryRoot, '.prettierignore'),
          path.join(downstreamDirectory, '.prettierignore'),
        );
        fs.writeFileSync(
          path.join(downstreamDirectory, fileName),
          "lockfileVersion: '9.0'\nimporters:\n    .:   {}\n",
        );
        const outcome = spawnSync(
          path.join(__dirname, '../node_modules/.bin/prettier'),
          ['--check', '.'],
          { encoding: 'utf8', cwd: downstreamDirectory },
        );
        expect(outcome.status).toBe(expectedStatus);
      } finally {
        fs.rmSync(downstreamDirectory, { recursive: true, force: true });
      }
    },
  );

  test('.github/dependabot.yml is no longer listed in FILES_TO_SYNC', () => {
    const { status, stdout } = runFilesToSyncArrayDeclaration();
    expect(status).toBe(0);
    const syncedFilePaths = stdout.split('\n').filter((line) => line !== '');
    expect(syncedFilePaths).not.toContain('.github/dependabot.yml');
  });

  test('scripts/ensure-repositories-management-scripts-typescript.sh is listed in FILES_TO_SYNC', () => {
    const { status, stdout } = runFilesToSyncArrayDeclaration();
    expect(status).toBe(0);
    const syncedFilePaths = stdout.split('\n').filter((line) => line !== '');
    expect(syncedFilePaths).toContain(
      'scripts/ensure-repositories-management-scripts-typescript.sh',
    );
  });
});

describe('update-repos FILES_TO_REMOVE', () => {
  test.each([
    '.github/workflows/commit-lint.yml',
    '.github/workflows/secret-scan.yml',
    '.github/workflows/create-pr.yml',
    'scripts/enable-auto-merge-error-handler.sh',
    'scripts/get-pr-node-id-with-retry.sh',
    '.github/workflows/close-manual-prs.yml',
    'scripts/enable-auto-merge-error-handler.test.ts',
  ])(
    '%s is listed in FILES_TO_REMOVE and not in FILES_TO_SYNC',
    (removedFilePath) => {
      const removed = runArrayDeclaration('FILES_TO_REMOVE');
      expect(removed.status).toBe(0);
      expect(removed.stdout.split('\n')).toContain(removedFilePath);
      const synced = runArrayDeclaration('FILES_TO_SYNC');
      expect(synced.status).toBe(0);
      expect(synced.stdout.split('\n')).not.toContain(removedFilePath);
    },
  );
});

const REPO_ROOT = path.join(__dirname, '../../..');
const LEGACY_REMOVAL_SCRIPT_PATH = path.join(
  REPO_ROOT,
  'scripts/remove-legacy-workflow-files.sh',
);

const EMPTY_FORMAT_TEST_JOB_RETIRED_PLACEHOLDER_CONTENT =
  'name: Empty format test\n' +
  '\n' +
  'on: push\n' +
  '\n' +
  'jobs:\n' +
  '  format:\n' +
  '    runs-on: ubuntu-latest\n' +
  '    steps:\n' +
  '      - run: echo "format"\n' +
  '  test:\n' +
  '    runs-on: ubuntu-latest\n' +
  '    steps:\n' +
  '      - run: echo "test"\n';

const sandboxDirectoriesPendingCleanup: string[] = [];
const sandboxDirectoriesEverCreated: string[] = [];

const runLegacyWorkflowFileRemovalScript = (
  syncedRepositoryRelativeFilePath: string,
  seedFileContent: string | undefined,
): string => {
  const sandbox = fs.mkdtempSync(
    path.join(os.tmpdir(), 'repositories-management-legacy-file-removal-'),
  );
  sandboxDirectoriesPendingCleanup.push(sandbox);
  sandboxDirectoriesEverCreated.push(sandbox);
  const clonedRepositoryDirectory = path.join(sandbox, 'example-repo');
  const targetFilePath = path.join(
    clonedRepositoryDirectory,
    syncedRepositoryRelativeFilePath,
  );
  if (seedFileContent !== undefined) {
    fs.mkdirSync(path.dirname(targetFilePath), { recursive: true });
    fs.writeFileSync(targetFilePath, seedFileContent);
  } else {
    fs.mkdirSync(clonedRepositoryDirectory, { recursive: true });
  }

  const outcome = spawnSync(
    'bash',
    [LEGACY_REMOVAL_SCRIPT_PATH, clonedRepositoryDirectory],
    { encoding: 'utf8' },
  );
  expect(outcome.status).toBe(0);

  return targetFilePath;
};

const remainsAfterLegacyWorkflowFileRemoval = (
  syncedRepositoryRelativeFilePath: string,
  shouldSeedFileBeforeRemoval = true,
  seedFileContent = 'placeholder content',
): boolean =>
  fs.existsSync(
    runLegacyWorkflowFileRemovalScript(
      syncedRepositoryRelativeFilePath,
      shouldSeedFileBeforeRemoval ? seedFileContent : undefined,
    ),
  );

const contentAfterLegacyWorkflowFileRemoval = (
  syncedRepositoryRelativeFilePath: string,
  seedFileContent: string,
): string | undefined => {
  const targetFilePath = runLegacyWorkflowFileRemovalScript(
    syncedRepositoryRelativeFilePath,
    seedFileContent,
  );
  return fs.existsSync(targetFilePath)
    ? fs.readFileSync(targetFilePath, 'utf8')
    : undefined;
};

describe('update-repos legacy workflow file removal', () => {
  afterEach(() => {
    for (const sandbox of sandboxDirectoriesPendingCleanup) {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
    sandboxDirectoriesPendingCleanup.length = 0;
  });

  test('removes the retired assign-all-cards-to-owner.yml workflow file from every synced repository', () => {
    expect(
      remainsAfterLegacyWorkflowFileRemoval(
        '.github/workflows/assign-all-cards-to-owner.yml',
      ),
    ).toBe(false);
  });

  test('removes the retired assign-all-card-to-owner.yml workflow file from every synced repository', () => {
    expect(
      remainsAfterLegacyWorkflowFileRemoval(
        '.github/workflows/assign-all-card-to-owner.yml',
      ),
    ).toBe(false);
  });

  test('removes the retired .github/dependabot.yml file from every synced repository', () => {
    expect(
      remainsAfterLegacyWorkflowFileRemoval('.github/dependabot.yml'),
    ).toBe(false);
  });

  test('removes the retired empty-format-test-job.yml workflow file when its content exactly matches the retired placeholder', () => {
    expect(
      remainsAfterLegacyWorkflowFileRemoval(
        '.github/workflows/empty-format-test-job.yml',
        true,
        EMPTY_FORMAT_TEST_JOB_RETIRED_PLACEHOLDER_CONTENT,
      ),
    ).toBe(false);
  });

  test('leaves empty-format-test-job.yml byte-for-byte unchanged when its content does not exactly match the retired placeholder', () => {
    const seedFileContent =
      EMPTY_FORMAT_TEST_JOB_RETIRED_PLACEHOLDER_CONTENT +
      '  statusline-test:\n' +
      '    runs-on: ubuntu-latest\n' +
      '    steps:\n' +
      '      - run: echo "statusline-test"\n';

    expect(
      contentAfterLegacyWorkflowFileRemoval(
        '.github/workflows/empty-format-test-job.yml',
        seedFileContent,
      ),
    ).toBe(seedFileContent);
  });

  test.each([
    '.github/workflows/assign-all-cards-to-owner.yml',
    '.github/workflows/assign-all-card-to-owner.yml',
    '.github/workflows/empty-format-test-job.yml',
    '.github/dependabot.yml',
  ])(
    'exits successfully and leaves %s absent when it was never present in the synced repository',
    (syncedRepositoryRelativeFilePath) => {
      expect(
        remainsAfterLegacyWorkflowFileRemoval(
          syncedRepositoryRelativeFilePath,
          false,
        ),
      ).toBe(false);
    },
  );

  test('removes every sandbox directory this describe block has ever created', () => {
    expect(sandboxDirectoriesEverCreated.length).toBeGreaterThan(0);
    for (const sandbox of sandboxDirectoriesEverCreated) {
      expect(fs.existsSync(sandbox)).toBe(false);
    }
  });
});

const repositoryWithCiVariable: RepositoryListEntry = {
  name: 'repository-with-ci-variable',
  isArchived: false,
  isPrivate: false,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};
const repositoryWithUnreadableVariable: RepositoryListEntry = {
  name: 'repository-with-unreadable-variable',
  isArchived: false,
  isPrivate: false,
  isFork: false,
  defaultBranchRef: { name: 'main' },
};
const ciVariableEnabled: RepositoryVariableState = {
  status: 'found',
  value: 'true',
};
const repositoryCiContexts = ['ci', 'umino-job'];
const recentPullRequestUpdatedAt = '2099-01-01T00:00:00Z';
const stalePullRequestUpdatedAt = '2000-01-01T00:00:00Z';

const branchProtectionPayloadWithContexts = (contexts: string[]): unknown => {
  const match = /BRANCH_PROTECTION_PAYLOAD='([^']*)'/.exec(workflowContent);
  if (match === null) {
    throw new Error(
      'the workflow declares no BRANCH_PROTECTION_PAYLOAD assignment',
    );
  }
  const payload: unknown = JSON.parse(match[1]);
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('required_status_checks' in payload) ||
    typeof payload.required_status_checks !== 'object' ||
    payload.required_status_checks === null
  ) {
    throw new Error(
      'BRANCH_PROTECTION_PAYLOAD declares no required_status_checks object',
    );
  }
  return {
    ...payload,
    required_status_checks: { ...payload.required_status_checks, contexts },
  };
};

const sentBranchProtectionBodies = (result: StepRunResult): unknown[] =>
  writeRequests(result).map((request): unknown => JSON.parse(request.data));

describe('repository-config required contexts per repository variable', () => {
  test('a repository whose variable is true is protected with the ci and umino-job contexts, every other field unchanged', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [repositoryWithCiVariable],
      repositoryVariables: {
        [repositoryWithCiVariable.name]: ciVariableEnabled,
      },
      unprotectedRepositories: [repositoryWithCiVariable.name],
      openPullRequestCheckRuns: {
        [repositoryWithCiVariable.name]: [['ci', 'umino-job']],
      },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(repositoryWithCiVariable.name, 'main'),
    ]);
    expect(sentBranchProtectionBodies(result)).toEqual([
      branchProtectionPayloadWithContexts(repositoryCiContexts),
    ]);
    expect(result.readOnlyEndpoints).toContain(
      `repos/${organizationName}/${repositoryWithCiVariable.name}/actions/variables/PULL_REQUEST_CHECKS_IN_REPOSITORY_CI`,
    );
  });

  test("a repository without the variable is protected with exactly today's payload", () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [mainDefaultBranchRepository],
    });
    expect(sentBranchProtectionBodies(result)).toEqual([
      branchProtectionPayloadWithContexts(requiredStatusCheckContexts),
    ]);
  });

  test('a repository without the variable whose variable read fails and which does not require ci is protected with the default contexts, as today', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [repositoryWithUnreadableVariable],
      repositoryVariables: {
        [repositoryWithUnreadableVariable.name]: { status: 'error' },
      },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(repositoryWithUnreadableVariable.name, 'main'),
    ]);
    expect(sentBranchProtectionBodies(result)).toEqual([
      branchProtectionPayloadWithContexts(requiredStatusCheckContexts),
    ]);
    expect(result.output).toContain(
      `WARNING: could not read the PULL_REQUEST_CHECKS_IN_REPOSITORY_CI variable of ${repositoryWithUnreadableVariable.name}; applying the default required status check contexts`,
    );
  });

  test('a repository whose variable read fails and which already requires ci gets no write, is warned and listed as failed', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [repositoryWithUnreadableVariable],
      repositoryVariables: {
        [repositoryWithUnreadableVariable.name]: { status: 'error' },
      },
      alreadyRequiredContexts: repositoryCiContexts,
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `WARNING: could not read the PULL_REQUEST_CHECKS_IN_REPOSITORY_CI variable of ${repositoryWithUnreadableVariable.name}, and it already requires the ci status check, so it is not reconfigured`,
    );
    expect(result.output).toContain(
      `  - ${repositoryWithUnreadableVariable.name}`,
    );
  });
  test('an open pull request idle for more than seven days that lacks the newly required context does not block protection', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [repositoryWithCiVariable],
      repositoryVariables: {
        [repositoryWithCiVariable.name]: ciVariableEnabled,
      },
      unprotectedRepositories: [repositoryWithCiVariable.name],
      openPullRequestCheckRuns: {
        [repositoryWithCiVariable.name]: [['umino-job'], ['ci', 'umino-job']],
      },
      openPullRequestUpdatedAt: {
        [repositoryWithCiVariable.name]: [
          stalePullRequestUpdatedAt,
          recentPullRequestUpdatedAt,
        ],
      },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(repositoryWithCiVariable.name, 'main'),
    ]);
  });

  test('a recent open pull request lacking the newly required context still withholds protection', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [repositoryWithCiVariable],
      repositoryVariables: {
        [repositoryWithCiVariable.name]: ciVariableEnabled,
      },
      unprotectedRepositories: [repositoryWithCiVariable.name],
      openPullRequestCheckRuns: {
        [repositoryWithCiVariable.name]: [['umino-job'], ['ci', 'umino-job']],
      },
      openPullRequestUpdatedAt: {
        [repositoryWithCiVariable.name]: [
          recentPullRequestUpdatedAt,
          stalePullRequestUpdatedAt,
        ],
      },
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `WARNING: ${repositoryWithCiVariable.name} neither already requires nor reports on every open pull request head: ci`,
    );
  });

  test('when every open pull request is idle for more than seven days, the repository is treated as having none and is withheld as today', () => {
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [repositoryWithCiVariable],
      repositoryVariables: {
        [repositoryWithCiVariable.name]: ciVariableEnabled,
      },
      unprotectedRepositories: [repositoryWithCiVariable.name],
      openPullRequestCheckRuns: {
        [repositoryWithCiVariable.name]: [['ci', 'umino-job']],
      },
      openPullRequestUpdatedAt: {
        [repositoryWithCiVariable.name]: [stalePullRequestUpdatedAt],
      },
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `WARNING: ${repositoryWithCiVariable.name} neither already requires nor reports on every open pull request head: ci, umino-job`,
    );
  });

  test('contexts the repository already requires are not checked against its open pull requests', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [repositoryWithCiVariable],
      repositoryVariables: {
        [repositoryWithCiVariable.name]: ciVariableEnabled,
      },
      alreadyRequiredContexts: repositoryCiContexts,
      openPullRequestCheckRuns: {
        [repositoryWithCiVariable.name]: [['build-and-test']],
      },
    });
    expect(writeRequests(result).map((request) => request.url)).toEqual([
      protectionUrl(repositoryWithCiVariable.name, 'main'),
    ]);
    expect(
      result.readOnlyEndpoints.filter((endpoint) =>
        endpoint.includes('/pulls'),
      ),
    ).toEqual([]);
  });
  test('a repository without the variable whose stale open pull request lacks umino-job stays withheld', () => {
    const withheldContexts = 'umino-job';
    const result = runStepScriptsExpectingFailure({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [unprotectedRepository],
      unprotectedRepositories: [unprotectedRepository.name],
      openPullRequestCheckRuns: {
        [unprotectedRepository.name]: [[]],
      },
      openPullRequestUpdatedAt: {
        [unprotectedRepository.name]: [stalePullRequestUpdatedAt],
      },
    });
    expect(writeRequests(result)).toEqual([]);
    expect(result.output).toContain(
      `WARNING: ${unprotectedRepository.name} neither already requires nor reports on every open pull request head: ${withheldContexts}\n`,
    );
  });
});

const fallbackBranchName = 'main';

const requiredStatusChecksUrl = (
  repositoryName: string,
  branchName: string,
): string =>
  `${protectionUrl(repositoryName, branchName)}/required_status_checks`;

const requiredStatusChecksFallbackPayload = (contexts: string[]): unknown => ({
  strict: false,
  contexts,
});

const onlyRequiredStatusChecksWarningLines = (
  output: string,
  repositoryName: string,
): string[] =>
  output
    .split('\n')
    .filter(
      (line) =>
        line.startsWith('WARNING:') &&
        line.includes(repositoryName) &&
        /\bonly\b/.test(line) &&
        line.includes('required status checks') &&
        /\bupdated\b/.test(line),
    );

type FallbackScenario = Omit<StepRunRequest, 'stepNames' | 'repositories'>;

type FallbackCase = {
  description: string;
  repository: RepositoryListEntry;
  succeeding: FallbackScenario;
  putFails: FallbackScenario;
  putAndPatchFail: FallbackScenario;
  expectedContexts: string[];
  fallbackApplies: boolean;
};

const ciVariableScenario: FallbackScenario = {
  repositoryVariables: {
    [repositoryWithCiVariable.name]: ciVariableEnabled,
  },
  unprotectedRepositories: [repositoryWithCiVariable.name],
  openPullRequestCheckRuns: {
    [repositoryWithCiVariable.name]: [['ci', 'umino-job']],
  },
};

const fallbackCases: FallbackCase[] = [
  {
    description: 'a repository on the default required status check contexts',
    repository: mainDefaultBranchRepository,
    succeeding: {},
    putFails: {
      serverErrorRepositories: [mainDefaultBranchRepository.name],
      serverErrorMethods: ['PUT'],
    },
    putAndPatchFail: {
      serverErrorRepositories: [mainDefaultBranchRepository.name],
      serverErrorMethods: ['PUT', 'PATCH'],
    },
    expectedContexts: requiredStatusCheckContexts,
    fallbackApplies: false,
  },
  {
    description:
      'a repository whose PULL_REQUEST_CHECKS_IN_REPOSITORY_CI variable is true',
    repository: repositoryWithCiVariable,
    succeeding: ciVariableScenario,
    putFails: {
      ...ciVariableScenario,
      serverErrorRepositories: [repositoryWithCiVariable.name],
      serverErrorMethods: ['PUT'],
    },
    putAndPatchFail: {
      ...ciVariableScenario,
      serverErrorRepositories: [repositoryWithCiVariable.name],
      serverErrorMethods: ['PUT', 'PATCH'],
    },
    expectedContexts: repositoryCiContexts,
    fallbackApplies: true,
  },
  {
    description:
      'a private repository that is not a fork, whose protection update is refused with the plan restriction, which is not a permanent refusal for it',
    repository: privateNonForkRepository,
    succeeding: {},
    putFails: {
      planGatedPutRepositories: [privateNonForkRepository.name],
    },
    putAndPatchFail: {
      planGatedPutRepositories: [privateNonForkRepository.name],
      serverErrorRepositories: [privateNonForkRepository.name],
      serverErrorMethods: ['PATCH'],
    },
    expectedContexts: requiredStatusCheckContexts,
    fallbackApplies: false,
  },
];

const fallbackApplyingCases = fallbackCases.filter(
  (fallbackCase) => fallbackCase.fallbackApplies,
);
const nonFallbackCases = fallbackCases.filter(
  (fallbackCase) => !fallbackCase.fallbackApplies,
);

describe('repository-config required status checks fallback when the protection update fails', () => {
  test('a failed protection update of a repository whose required contexts include ci is followed by a required status checks PATCH with strict false and the repository contexts', () => {
    for (const fallbackCase of fallbackApplyingCases) {
      const repositoryName = fallbackCase.repository.name;
      const result = runStepScriptsExpectingSuccess({
        stepNames: [helperStepName, branchProtectionStepName],
        repositories: [fallbackCase.repository],
        ...fallbackCase.putFails,
      });
      const writes = writeRequests(result);
      expect({
        case: fallbackCase.description,
        requests: writes.map((request) => `${request.method} ${request.url}`),
      }).toEqual({
        case: fallbackCase.description,
        requests: [
          `PUT ${protectionUrl(repositoryName, fallbackBranchName)}`,
          `PATCH ${requiredStatusChecksUrl(repositoryName, fallbackBranchName)}`,
        ],
      });
      const patch = writes[1];
      expect({
        case: fallbackCase.description,
        authorization: patch.authorization,
        payload: requestPayload(patch),
      }).toEqual({
        case: fallbackCase.description,
        authorization: `token ${appTokenCredential}`,
        payload: requiredStatusChecksFallbackPayload(
          fallbackCase.expectedContexts,
        ),
      });
    }
  });

  test('a failed protection update of a repository whose required contexts do not include ci sends no required status checks PATCH and is listed as failed exactly as today', () => {
    for (const fallbackCase of nonFallbackCases) {
      const repositoryName = fallbackCase.repository.name;
      const result = runStepScriptsExpectingFailure({
        stepNames: [helperStepName, branchProtectionStepName],
        repositories: [fallbackCase.repository],
        ...fallbackCase.putFails,
      });
      expect({
        case: fallbackCase.description,
        requests: writeRequests(result).map(
          (request) => `${request.method} ${request.url}`,
        ),
      }).toEqual({
        case: fallbackCase.description,
        requests: [`PUT ${protectionUrl(repositoryName, fallbackBranchName)}`],
      });
      expect({
        case: fallbackCase.description,
        failedUpdateWarning: result.output.includes(
          `WARNING: failed to update branch protection for ${repositoryName}; continuing with the remaining repositories`,
        ),
        requiredContextsWarning: result.output.includes(
          `WARNING: ${repositoryName} must report every required status check context: ${fallbackCase.expectedContexts.join(', ')}`,
        ),
        listedAsFailed: result.output.includes(`  - ${repositoryName}`),
        onlyRequiredStatusChecksWarningCount:
          onlyRequiredStatusChecksWarningLines(result.output, repositoryName)
            .length,
      }).toEqual({
        case: fallbackCase.description,
        failedUpdateWarning: true,
        requiredContextsWarning: true,
        listedAsFailed: true,
        onlyRequiredStatusChecksWarningCount: 0,
      });
    }
  });

  test('a successful required status checks PATCH counts the repository as configured and warns that only its required status checks were updated', () => {
    for (const fallbackCase of fallbackApplyingCases) {
      const repositoryName = fallbackCase.repository.name;
      const result = runStepScriptsExpectingSuccess({
        stepNames: [helperStepName, branchProtectionStepName],
        repositories: [fallbackCase.repository],
        ...fallbackCase.putFails,
      });
      expect({
        case: fallbackCase.description,
        onlyRequiredStatusChecksWarningCount:
          onlyRequiredStatusChecksWarningLines(result.output, repositoryName)
            .length,
        listedAsFailed: result.output.includes(`  - ${repositoryName}`),
        configured: result.output.includes(
          'Configured 1 of 1 repositories for branch protection',
        ),
      }).toEqual({
        case: fallbackCase.description,
        onlyRequiredStatusChecksWarningCount: 1,
        listedAsFailed: false,
        configured: true,
      });
    }
  });

  test('a required status checks PATCH that also fails lists the repository as failed exactly as a failed protection update is listed today', () => {
    for (const fallbackCase of fallbackApplyingCases) {
      const repositoryName = fallbackCase.repository.name;
      const result = runStepScriptsExpectingFailure({
        stepNames: [helperStepName, branchProtectionStepName],
        repositories: [fallbackCase.repository],
        ...fallbackCase.putAndPatchFail,
      });
      expect({
        case: fallbackCase.description,
        requests: writeRequests(result).map(
          (request) => `${request.method} ${request.url}`,
        ),
      }).toEqual({
        case: fallbackCase.description,
        requests: [
          `PUT ${protectionUrl(repositoryName, fallbackBranchName)}`,
          `PATCH ${requiredStatusChecksUrl(repositoryName, fallbackBranchName)}`,
        ],
      });
      expect({
        case: fallbackCase.description,
        failedUpdateWarning: result.output.includes(
          `WARNING: failed to update branch protection for ${repositoryName}; continuing with the remaining repositories`,
        ),
        requiredContextsWarning: result.output.includes(
          `WARNING: ${repositoryName} must report every required status check context: ${fallbackCase.expectedContexts.join(', ')}`,
        ),
        listedAsFailed: result.output.includes(`  - ${repositoryName}`),
        onlyRequiredStatusChecksWarningCount:
          onlyRequiredStatusChecksWarningLines(result.output, repositoryName)
            .length,
      }).toEqual({
        case: fallbackCase.description,
        failedUpdateWarning: true,
        requiredContextsWarning: true,
        listedAsFailed: true,
        onlyRequiredStatusChecksWarningCount: 0,
      });
    }
  });

  test('a plan-gate refusal of the protection update is skipped as today and sends no required status checks PATCH', () => {
    const result = runStepScriptsExpectingSuccess({
      stepNames: [helperStepName, branchProtectionStepName],
      repositories: [privateForkRepository, mainDefaultBranchRepository],
      planGatedPutRepositories: [privateForkRepository.name],
    });
    expect(requestSummaries(result)).toEqual([
      `GET ${protectionUrl(privateForkRepository.name, fallbackBranchName)}`,
      `PUT ${protectionUrl(privateForkRepository.name, fallbackBranchName)}`,
      `GET ${protectionUrl(mainDefaultBranchRepository.name, fallbackBranchName)}`,
      `PUT ${protectionUrl(mainDefaultBranchRepository.name, fallbackBranchName)}`,
    ]);
    expect(result.output).toContain(
      `EXPECTED SKIP: ${privateForkRepository.name} is a private fork, so this feature is gated by the plan of its fork network and the API refuses it permanently`,
    );
  });

  test('a successful protection update sends no required status checks PATCH', () => {
    for (const fallbackCase of fallbackCases) {
      const repositoryName = fallbackCase.repository.name;
      const result = runStepScriptsExpectingSuccess({
        stepNames: [helperStepName, branchProtectionStepName],
        repositories: [fallbackCase.repository],
        ...fallbackCase.succeeding,
      });
      expect({
        case: fallbackCase.description,
        requests: writeRequests(result).map(
          (request) => `${request.method} ${request.url}`,
        ),
      }).toEqual({
        case: fallbackCase.description,
        requests: [`PUT ${protectionUrl(repositoryName, fallbackBranchName)}`],
      });
    }
  });
});
