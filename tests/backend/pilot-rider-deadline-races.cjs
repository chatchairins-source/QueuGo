'use strict';
const assert = require('node:assert/strict');
const {Client} = require('pg');
const url = new URL(process.env.QG_CASH_HELPER_TEST_DATABASE_URL || '');
assert.ok(['postgres:','postgresql:'].includes(url.protocol));
assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
assert.equal(url.pathname,'/qg_cash_helper_test_ci');
assert.equal(url.port,'55440');
const uuid = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const connect = async () => {
  const c = new Client({connectionString:url.href,connectionTimeoutMillis:5000});
  await c.connect();
  await c.query("SET statement_timeout='15000ms'");
  return c;
};
const scalar = async (c,sql,values=[]) => (await c.query(sql,values)).rows[0];
(async () => {
  const clients = await Promise.all([connect(),connect(),connect()]);
  const [cron,rider,observer] = clients;
  try {
    await cron.query("SELECT set_config('qg.test_actor_role','admin',false)");
    await cron.query(`UPDATE public.system_settings SET value='{"orderTimeout":"30"}' WHERE key='app'`);
    await rider.query("SELECT set_config('qg.test_actor_role','rider',false)");
    await rider.query("SELECT set_config('qg.test_auth_uid',$1,false)",[uuid(1299)]);
    const seed = async (id,remaining) => {
      await cron.query('SELECT public.qg_test_seed_timeout($1,9)',[id]);
      await cron.query(`UPDATE public.orders SET fulfillment_vertical='food',
        rider_search_started_at=clock_timestamp()-interval '10 minutes'+$2::int*interval '1 second'
        WHERE id=$1`,[id,remaining]);
      await cron.query("SELECT qg_private.enroll_pilot_rider_search($1,'queuego_before_merchant')",[id]);
      assert.equal(Number((await scalar(cron,`SELECT extract(epoch FROM
        pilot_rider_search_deadline_at-rider_search_started_at) AS seconds FROM public.orders WHERE id=$1`,[id])).seconds),600);
    };
    const waitDeadline = id => cron.query(`SELECT pg_sleep(greatest(0,extract(epoch FROM
      pilot_rider_search_deadline_at-clock_timestamp()))::double precision+0.05)
      FROM public.orders WHERE id=$1`,[id]);
    const claim = id => scalar(rider,'SELECT public.rider_claim_order($1) AS status',[id]);
    const terminalize = async () => Number((await scalar(cron,'SELECT qg_private.cancel_pilot_rider_timeout_cash(30) AS n')).n);
    const state = id => scalar(observer,`SELECT o.status,o.rider_id,p.status AS payment,d.status AS delivery,
      (SELECT count(*)::int FROM public.audit_logs WHERE entity_id=o.id AND action='rider_claim') AS claims,
      (SELECT count(*)::int FROM public.audit_logs WHERE entity_id=o.id AND action='no_rider_timeout') AS timeouts
      FROM public.orders o JOIN public.payments p ON p.order_id=o.id JOIN public.deliveries d ON d.order_id=o.id
      WHERE o.id=$1`,[id]);

    // Claim wins while still eligible, retaining the row lock past deadline.
    const first=uuid(1260);
    await seed(first,4);
    await cron.query("SELECT set_config('qg.test_actor_role','',false)");
    await rider.query('BEGIN');
    assert.equal((await claim(first)).status,'rider_assigned');
    await waitDeadline(first);
    assert.equal(await terminalize(),0,'timeout must skip locked claim');
    await rider.query('COMMIT');
    assert.equal(await terminalize(),0);
    assert.deepEqual(await state(first),{status:'rider_assigned',rider_id:uuid(1298),payment:'pending',delivery:'assigned',claims:1,timeouts:0});
    await cron.query("SELECT set_config('qg.test_actor_role','admin',false)");
    await cron.query("UPDATE public.orders SET status='completed' WHERE id=$1",[first]);

    // Timeout wins; verify actual lock contention, not sequential simulation.
    const second=uuid(1261);
    await seed(second,-1);
    await cron.query("SELECT set_config('qg.test_actor_role','',false)");
    const cronPid=(await scalar(cron,'SELECT pg_backend_pid() AS pid')).pid;
    const riderPid=(await scalar(rider,'SELECT pg_backend_pid() AS pid')).pid;
    await cron.query('BEGIN');
    assert.equal(await terminalize(),1);
    const rejected=assert.rejects(claim(second),/order no longer available/);
    rejected.catch(()=>{});
    let blocked=false;
    for(let i=0;i<150;i++){
      const pids=(await scalar(observer,'SELECT pg_blocking_pids($1) AS pids',[riderPid])).pids;
      if(pids.includes(cronPid)){blocked=true;break;}
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    await cron.query('COMMIT');
    await rejected;
    assert.ok(blocked,'actual Rider RPC must wait on timeout row lock');
    assert.equal(await terminalize(),0);
    assert.deepEqual(await state(second),{status:'cancelled',rider_id:null,payment:'cancelled',delivery:'cancelled',claims:0,timeouts:1});
    console.log('PILOT_600_SECOND_REAL_POSTGRES_RACES_PASS (synthetic fixture only)');
  } finally {
    await Promise.allSettled(clients.map(c=>c.query('ROLLBACK')));
    await Promise.all(clients.map(c=>c.end()));
  }
})().catch(e=>{console.error(e);process.exitCode=1});
