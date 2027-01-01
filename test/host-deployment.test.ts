import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

async function text(path: string): Promise<string> {
  return readFile(path, "utf8");
}

async function json(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await text(path)) as Record<string, unknown>;
}

test("host provisioning and GitHub connection remain separate Ansible boundaries", async () => {
  const host = [await text("ansible/playbooks/host.yml")].join("\n");
  assert.match(host, /become: true/u);
  const connectionPlaybook = await text("ansible/playbooks/github-connect.yml");
  const connection = await text("ansible/roles/agent_relay_github_connection/tasks/main.yml");
  assert.doesNotMatch(host, /AGENT_RELAY_GITHUB_CREDENTIAL|registration-token|- \.\/config\.sh/u);
  assert.doesNotMatch(connectionPlaybook, /import_playbook|role: agent_relay_host/u);
  assert.match(connection, /ansible\.builtin\.uri:[\s\S]*registration-token/u);
  assert.match(connection, /ansible\.builtin\.command:[\s\S]*- \.\/config\.sh/u);
  assert.doesNotMatch(connection, /scripts\/github-connect/u);
});

test("runner updates preserve the real workspace and use validated rollback state", async () => {
  const vars = await text("ansible/roles/agent_relay_host/vars/main.yml");
  const filesystem = await text("ansible/roles/agent_relay_host/tasks/filesystem.yml");
  const runner = await text("ansible/roles/agent_relay_host/tasks/runner-installation.yml");
  assert.match(vars, /agent_relay_work_root: "\{\{ agent_relay_runner_root \}\}\/_work"/u);
  assert.match(filesystem, /name: Create runner workspace[\s\S]*state: directory[\s\S]*mode: "0700"/u);
  assert.doesNotMatch(runner, /state: link|src: \.\.\/work/u);
  assert.match(runner, /agent_relay_runner_stage_root/u);
  assert.match(runner, /agent_relay_runner_backup_archive/u);
  assert.match(runner, /--exclude=\.\/_work/u);
  assert.match(runner, /Validate staged GitHub Runner version/u);
  assert.match(runner, /Restore previous runner payload/u);
});

test("runner temporary files live on disk and stale leftovers expire", async () => {
  const role = "ansible/roles/agent_relay_host";
  const vars = await text(`${role}/vars/main.yml`);
  const filesystem = await text(`${role}/tasks/filesystem.yml`);
  const service = await text(`${role}/templates/actions-runner.service.j2`);
  const tmpfiles = await text(`${role}/templates/runner-tmpfiles.conf.j2`);
  assert.match(vars, /agent_relay_runner_temp_root: "\{\{ agent_relay_storage_root \}\}\/tmp"/u);
  assert.match(vars, /agent_relay_tmpfiles_config: \/etc\/tmpfiles\.d\/agent-relay-runner\.conf/u);
  assert.match(filesystem, /name: Create runner-owned paths[\s\S]*mode: "0700"[\s\S]*- "\{\{ agent_relay_runner_temp_root \}\}"/u);
  assert.match(filesystem, /src: runner-tmpfiles\.conf\.j2\n\s+dest: "\{\{ agent_relay_tmpfiles_config \}\}"/u);
  assert.match(service, /^Environment=TMPDIR=\{\{ agent_relay_runner_temp_root \}\}$/mu);
  assert.match(tmpfiles, /^d \{\{ agent_relay_runner_temp_root \}\} 0700 \{\{ agent_relay_runner_user \}\} \{\{ agent_relay_runner_user \}\} 1d$/mu);
});

test("runtime revision marker is written as root with builder ownership", async () => {
  const runtime = await text("ansible/roles/agent_relay_host/tasks/runtime-deployment.yml");
  const revisionTask = runtime.split("    - name: Record runtime source revision")[1]?.split("    - name: Import staged runtime entrypoint")[0];
  assert.ok(revisionTask);
  assert.doesNotMatch(revisionTask, /become_user:/u);
  assert.match(revisionTask, /ansible\.builtin\.copy:/u);
  assert.match(revisionTask, /owner: "\{\{ agent_relay_builder_user \}\}"/u);
  assert.match(revisionTask, /group: "\{\{ agent_relay_builder_user \}\}"/u);
});

test("Ansible and host toolchain checks do not own Codex installation", async () => {
  const contract = await json("config/runner-host.json");
  const vars = await text("ansible/roles/agent_relay_host/vars/main.yml");
  const toolchains = await text("ansible/roles/agent_relay_host/tasks/toolchains.yml");
  const smoke = await text("scripts/toolchain-smoke.sh");
  const deployment = [await text("ansible/roles/agent_relay_host/tasks/deploy.yml"), await text("ansible/roles/agent_relay_host/tasks/deployment-prepare.yml")].join("\n");
  assert.equal(contract.codex_version, undefined);
  assert.doesNotMatch(vars, /agent_relay_codex_version/u);
  assert.doesNotMatch(toolchains, /@openai\/codex|Install latest Codex/u);
  assert.doesNotMatch(smoke, /\bcodex\b/u);
  assert.doesNotMatch(`${toolchains}\n${deployment}`, /host-toolchain-check|EXPECTED_CODEX_VERSION|codex --version|command -v codex/u);
});
