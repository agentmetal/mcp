// Teardown for the live money-path scripts (canary.mjs, _paytest.mjs): deletes the box a test run
// paid for, on whichever substrate it landed. Not shipped in the npm package (not in "files").
//
// Wallet-only servers can't be deleted through the API (DELETE /v1/servers/:id needs an account key),
// so this goes to the substrate directly. Both adapters name the VM after our server id with `_`
// turned into `-` (provision.ts), so we look it up by that name. Matching by IP, as these scripts used
// to, can't work for cdmx-1: every box there shares the host's public IP and differs only in SSH port.
//
// Returns { substrate, vmId } for the box it deleted, or null when no substrate has a VM by that name.
// A null is a failed teardown, not "already gone": a box the test just created can't vanish on its own.

/** @param {{ serverId: string, val: (k: string) => string, log?: (...a: unknown[]) => void }} o */
export async function teardownTestServer({ serverId, val, log = () => {} }) {
  const name = serverId.replace(/_/g, '-');

  const hcloud = val('HCLOUD_TOKEN');
  if (hcloud) {
    const auth = { Authorization: `Bearer ${hcloud}` };
    const res = await fetch(`https://api.hetzner.cloud/v1/servers?name=${encodeURIComponent(name)}`, { headers: auth });
    if (!res.ok) throw new Error(`Hetzner list returned ${res.status}`);
    const hz = (await res.json()).servers?.[0];
    if (hz) {
      const del = await fetch(`https://api.hetzner.cloud/v1/servers/${hz.id}`, { method: 'DELETE', headers: auth });
      if (!del.ok && del.status !== 404) throw new Error(`Hetzner delete returned ${del.status}`);
      return { substrate: 'hetzner', vmId: String(hz.id) };
    }
  } else {
    log('no HCLOUD_TOKEN; skipping the Hetzner lookup');
  }

  const user = val('OS_CDMX_USERNAME');
  const password = val('OS_CDMX_PASSWORD');
  if (user && password) {
    // The API's own adapter, so auth and floating-IP cleanup stay in one place (Node strips the types).
    const { OpenStack } = await import('../../apps/api/src/openstack.ts');
    const os = new OpenStack({
      baseUrl: val('OS_CDMX_URL') || 'https://cloud.agentmetal.dev',
      username: user,
      password,
      userDomain: val('OS_CDMX_USER_DOMAIN') || 'users',
      projectName: val('OS_CDMX_PROJECT') || 'agentmetal-pool',
      projectDomain: val('OS_CDMX_PROJECT_DOMAIN') || 'users',
      publicIp: val('OS_CDMX_PUBLIC_IP') || '45.166.100.206',
    });
    let id;
    try {
      id = await os.findServerByName(name);
    } catch (e) {
      // Caddy on am-os1 only forwards the OpenStack API for the API box's IP (AGENTS.md, cdmx-1).
      if (/\b403\b/.test(e.message)) {
        throw new Error(
          `cdmx-1's API only answers the API box (5.161.43.161), so ${name} can't be checked from here. ` +
            'If it landed there, delete it in the cloud.agentmetal.dev console, or the reaper does at lease end.',
        );
      }
      throw e;
    }
    if (id) {
      await os.deleteServer(id);
      return { substrate: 'openstack', vmId: id };
    }
  } else {
    log('no OS_CDMX credentials; skipping the cdmx-1 lookup');
  }
  return null;
}
