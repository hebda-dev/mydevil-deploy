// @ts-check
// The files init writes into a project (m3-config-presets-plan.md §6 step 6, decision M3-D12): the config file and
// a CI file for the platform. GitHub gets this action pinned to the release's commit, with a build job that never
// sees the deploy key; GitLab includes ci/gitlab.yml from this repository at that commit; Bitbucket and Forgejo get
// a generated file marked as not yet verified in CI. Every action and image is pinned (src/init/pins.js).
import { ACTIONS, NODE_IMAGE } from './pins.js';
import { SCHEMA_ID } from '../schema.js';

/**
 * @typedef {{ name: string, domain: string }} Env
 * @typedef {{
 *   envs: Env[], branch: string, packageManager: string, lockfile?: boolean, build: boolean, buildDir: string,
 *   version: string, commit: string,
 * }} CiOptions
 * @typedef {{ path: string, content: string, note?: string }} ProjectFile
 */

/** Shown where the release commit is unknown (a copy of the package that was not published). */
const SHA_PLACEHOLDER = '<full-commit-sha>';
const UNVERIFIED = 'not yet verified in CI on this platform: check the first run (https://mydevil-deploy.hebda.dev/ci.html)';

/** The connection keys of a level of the config file. */
const CONNECTION = Object.freeze(['host', 'username', 'known_hosts']);

/**
 * The config file: the preset, the connection and one entry per environment. Settings of an existing file are kept;
 * the answers replace only what they set. An account shared by every environment goes to the top level; when the
 * accounts differ, each environment gets its own and the top level none (decision D18). An environment of the
 * existing file that init does not set up keeps the account it used.
 *
 * @param {{ preset: string, envs: (Env & { host: string, username: string, knownHosts?: string })[], source?: string, existing?: Record<string, any> }} o
 * @returns {Record<string, unknown>}
 */
function configObject({ preset, envs, source, existing = {} }) {
  const { $schema: _schema, preset: _preset, host: oldHost, username: oldUser, known_hosts: oldKnown, environments: oldEnvs = {}, ...rest } = existing;
  /** @param {Record<string, any>} level @returns {Record<string, any>} */
  const without = (level) => Object.fromEntries(Object.entries(level).filter(([k]) => !CONNECTION.includes(k)));
  /**
   * The connection of an environment: the host key just read, else the one the file had for the same server (a key
   * of another server would only make the deployment fail; the next steps say to pin the new one).
   * @param {{ host: string, username: string, knownHosts?: string }} e @param {Record<string, any>} own
   */
  const connection = (e, own) => {
    const before = own.host !== undefined ? { host: own.host, known: own.known_hosts } : { host: oldHost, known: oldKnown };
    const known = e.knownHosts ?? (before.host === e.host ? before.known : undefined);
    return { host: e.host, username: e.username, ...(known ? { known_hosts: known } : {}) };
  };
  const shared = envs.every((e) => e.host === envs[0].host && e.username === envs[0].username);
  /** @type {Record<string, any>} */
  const top = shared ? connection(envs[0], oldEnvs[envs[0].name] ?? {}) : {};

  /** @type {Record<string, any>} */
  const environments = {};
  for (const [name, own] of Object.entries(oldEnvs)) {
    if (envs.some((e) => e.name === name)) continue;
    // Not set up now: it keeps the top-level account it relied on, if that changes.
    const relied = own.host === undefined && oldHost !== undefined && (top.host !== oldHost || top.username !== oldUser);
    environments[name] = relied
      ? { host: oldHost, username: oldUser, ...(oldKnown ? { known_hosts: oldKnown } : {}), ...without(own) }
      : own;
  }
  for (const e of envs) {
    const own = oldEnvs[e.name] ?? {};
    environments[e.name] = { ...(shared ? {} : connection(e, own)), ...without(own), domain: e.domain };
  }
  // The order of the file: environments of the existing file first, as they were.
  const order = [...Object.keys(oldEnvs), ...envs.map((e) => e.name).filter((n) => !(n in oldEnvs))];
  return {
    $schema: SCHEMA_ID,
    preset,
    ...top,
    ...(source ? { source } : {}),
    ...rest,
    environments: Object.fromEntries(order.map((n) => [n, environments[n]])),
  };
}

/** The install of a build: from the lockfile when there is one. @param {CiOptions} o */
const installCommand = (o) =>
  o.packageManager === 'pnpm' ? 'pnpm install --frozen-lockfile' : o.packageManager === 'yarn' ? 'yarn install --immutable' : o.lockfile === false ? 'npm install' : 'npm ci';
/** @param {string} pm */
const runCommand = (pm) => (pm === 'npm' ? 'npm run build' : `${pm} run build`);

/**
 * One GitHub (or Forgejo) workflow per environment: the first deploys on a push to the branch, the others run by
 * hand. The build job has no secrets; the deploy job runs only this action, with the key as an environment secret.
 *
 * @param {Env} env
 * @param {boolean} first
 * @param {CiOptions} o
 * @param {'github' | 'forgejo'} flavour
 * @returns {string}
 */
function actionsWorkflow(env, first, o, flavour) {
  const forgejo = flavour === 'forgejo';
  // Forgejo resolves short action names against its own mirror; full URLs keep the pinned GitHub commits.
  const use = (/** @type {string} */ a) => (forgejo ? `https://github.com/${a}` : a);
  const action = `${forgejo ? 'https://github.com/' : ''}hebda-dev/mydevil-deploy@${o.commit || SHA_PLACEHOLDER} # v${o.version}`;
  const runner = forgejo
    ? ['    runs-on: docker # the label of your Forgejo runner (Forgejo runner 9.1 or newer, for node24)', '    container:', `      image: ${NODE_IMAGE}`]
    : ['    runs-on: ubuntu-latest'];
  const checkout = [`      - uses: ${use(ACTIONS.checkout)}`, '        with:', '          persist-credentials: false'];
  const lines = [
    `# Generated by mydevil-deploy init${forgejo ? `; ${UNVERIFIED}` : ''}.`,
    '# The settings are in mydevil-deploy.json; the deploy key is the environment secret MYDEVIL_SSH_KEY.',
    `name: Deploy ${env.name}`,
    '',
    'on:',
    ...(first ? ['  push:', `    branches: [${o.branch}]`] : []),
    '  workflow_dispatch:',
    '',
    'permissions:',
    '  contents: read',
    '',
    'concurrency:',
    `  group: mydevil-deploy-${env.name}`,
    '  cancel-in-progress: false',
    '',
    'jobs:',
  ];
  if (o.build) {
    lines.push(
      '  build:',
      ...runner,
      '    timeout-minutes: 15',
      '    steps:',
      ...checkout,
      ...(forgejo ? [] : [
        `      - uses: ${use(ACTIONS.setupNode)}`,
        '        with:',
        '          node-version: 24',
        ...(o.packageManager === 'npm' && o.lockfile !== false ? ['          cache: npm'] : []),
      ]),
      ...(o.packageManager === 'npm' ? [] : ['      - run: corepack enable']),
      `      - run: ${installCommand(o)}`,
      `      - run: ${runCommand(o.packageManager)}`,
      `      - uses: ${use(ACTIONS.uploadArtifact)}`,
      '        with:',
      '          name: build',
      `          path: ${o.buildDir}/`,
      '          if-no-files-found: error',
      '',
    );
  }
  lines.push(
    '  deploy:',
    ...(o.build ? ['    needs: build'] : []),
    ...runner,
    '    timeout-minutes: 30',
    '    environment:',
    `      name: ${env.name}`,
    `      url: \${{ steps.deploy.outputs.url }}`,
    '    steps:',
    ...checkout,
    ...(forgejo ? ['      - run: apk add --no-cache rsync openssh-client'] : []),
    ...(o.build ? [`      - uses: ${use(ACTIONS.downloadArtifact)}`, '        with:', '          name: build', `          path: ${o.buildDir}/`] : []),
    '      - id: deploy',
    `        uses: ${action}`,
    '        with:',
    '          ssh_private_key: ${{ secrets.MYDEVIL_SSH_KEY }}',
    `          env: ${env.name}`,
    '',
  );
  return lines.join('\n');
}

/**
 * .gitlab-ci.yml: includes ci/gitlab.yml at the release commit and extends it once per environment.
 *
 * @param {CiOptions} o
 * @returns {string}
 */
function gitlabCi(o) {
  const lines = [
    '# Generated by mydevil-deploy init. The settings are in mydevil-deploy.json; the deploy key is the',
    '# protected File variable MYDEVIL_SSH_KEY_FILE (https://mydevil-deploy.hebda.dev/ci.html).',
    'include:',
    `  - remote: https://raw.githubusercontent.com/hebda-dev/mydevil-deploy/${o.commit || SHA_PLACEHOLDER}/ci/gitlab.yml`,
    '',
  ];
  if (o.build) {
    lines.push(
      'build:',
      '  stage: build',
      `  image: ${NODE_IMAGE}`,
      '  script:',
      ...(o.packageManager === 'npm' ? [] : ['    - corepack enable']),
      `    - ${installCommand(o)}`,
      `    - ${runCommand(o.packageManager)}`,
      '  artifacts:',
      '    paths:',
      `      - ${o.buildDir}/`,
      '',
    );
  }
  o.envs.forEach((env, i) => {
    lines.push(
      `deploy-${env.name}:`,
      '  extends: .mydevil-deploy',
      ...(o.build ? ['  needs: [build]'] : []),
      '  variables:',
      `    MYDEVIL_DEPLOY_VERSION: "${o.version}"`,
      `    MYDEVIL_ENV: ${env.name}`,
      '  environment:',
      `    name: ${env.name}`,
      `    url: https://${env.domain}/`,
      '  rules:',
      '    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH',
      ...(i === 0 ? [] : ['      when: manual']),
      '',
    );
  });
  return lines.join('\n');
}

/**
 * bitbucket-pipelines.yml: the CLI from npm in a pinned Node.js image. Bitbucket masks only single-line secured
 * variables, so the key is stored base64-encoded and decoded for the one command.
 *
 * @param {CiOptions} o
 * @returns {string}
 */
function bitbucketPipelines(o) {
  const step = (/** @type {Env} */ env, /** @type {boolean} */ manual) => [
    '      - step:',
    `          name: Deploy ${env.name}`,
    `          deployment: ${env.name}`,
    ...(manual ? ['          trigger: manual'] : []),
    '          script:',
    '            - apk add --no-cache rsync openssh-client',
    `            - MYDEVIL_SSH_KEY="$(printf '%s' "$MYDEVIL_SSH_KEY_B64" | base64 -d)" npx --yes mydevil-deploy@${o.version} --config mydevil-deploy.json --env ${env.name}`,
  ];
  const build = o.build
    ? [
      '      - step:',
      '          name: Build',
      '          script:',
      ...(o.packageManager === 'npm' ? [] : ['            - corepack enable']),
      `            - ${installCommand(o)}`,
      `            - ${runCommand(o.packageManager)}`,
      '          artifacts:',
      `            - ${o.buildDir}/**`,
    ]
    : [];
  return [
    `# Generated by mydevil-deploy init; ${UNVERIFIED}.`,
    '# The settings are in mydevil-deploy.json; the deploy key is the secured deployment variable',
    '# MYDEVIL_SSH_KEY_B64 (the private key, base64-encoded on one line).',
    `image: ${NODE_IMAGE}`,
    '',
    'pipelines:',
    '  branches:',
    `    ${o.branch}:`,
    ...build,
    ...step(o.envs[0], false),
    ...o.envs.slice(1).flatMap((e) => step(e, true)),
    '',
  ].join('\n');
}

/**
 * The CI files for a platform.
 *
 * @param {string} ci github, gitlab, forgejo, bitbucket or none
 * @param {CiOptions} o
 * @returns {ProjectFile[]}
 */
function ciFiles(ci, o) {
  if (ci === 'github' || ci === 'forgejo') {
    const dir = ci === 'github' ? '.github/workflows' : '.forgejo/workflows';
    return o.envs.map((env, i) => ({ path: `${dir}/deploy-${env.name}.yml`, content: actionsWorkflow(env, i === 0, o, ci) }));
  }
  if (ci === 'gitlab') return [{ path: '.gitlab-ci.yml', content: gitlabCi(o) }];
  if (ci === 'bitbucket') return [{ path: 'bitbucket-pipelines.yml', content: bitbucketPipelines(o) }];
  return [];
}

/**
 * Lines for an existing CODEOWNERS file: the config file and the CI files belong to the owners of its catch-all
 * rule (or its first rule). Returns '' when the file has no owners to copy.
 *
 * @param {string} codeowners the current contents
 * @param {string[]} paths
 * @returns {string}
 */
function codeownersLines(codeowners, paths) {
  const rules = codeowners.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const rule = rules.find((l) => l.split(/\s+/)[0] === '*') ?? rules[0];
  const owners = rule?.split(/\s+/).slice(1).join(' ') ?? '';
  if (!owners) return '';
  const missing = paths.filter((p) => !rules.some((l) => l.split(/\s+/)[0] === `/${p}`));
  return missing.map((p) => `/${p} ${owners}`).join('\n');
}

export { SHA_PLACEHOLDER, configObject, ciFiles, codeownersLines };
