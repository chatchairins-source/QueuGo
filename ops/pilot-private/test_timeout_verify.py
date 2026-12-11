"""Unit checks of scheduler and snapshot verification; no database connection or acceptance claim."""
import ast
import copy
import json
import re
import tempfile
from pathlib import Path
import unittest
import uuid

source = Path(__file__).with_name('pilot-timeout-staging-acceptance.py')
nodes = [n for n in ast.parse(source.read_text()).body
         if isinstance(n, ast.FunctionDef) and n.name in {'require', 'verify', 'read_phases', 'require_inventory_ready', 'require_pilot_cron'}]
assert {n.name for n in nodes} == {'require', 'verify', 'read_phases', 'require_inventory_ready', 'require_pilot_cron'}
SCENARIOS = {'cash', 'transfer_unpaid', 'transfer_paid', 'stock', 'claim_wins', 'timeout_wins'}
ns = {'re': re, 'uuid': uuid, 'SCENARIOS': SCENARIOS, 'read': lambda p: json.loads(p.read_text())}
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), 'exec'), ns)
verify = ns['verify']
read_phases = ns['read_phases']


def fixture():
    before, after = {}, {}
    for i, name in enumerate(sorted(SCENARIOS), 1):
        paid = name == 'transfer_paid'
        a = dict(order_id=str(uuid.UUID(int=i)), rider_search_started_at='start',
                 pilot_rider_search_deadline_at='deadline', deadline_seconds=600,
                 since_deadline=-0.5, payment_method='transfer' if name.startswith('transfer') else 'cash',
                 status='searching_rider', assigned=False, offers=1, offer_history=1,
                 alerts=1, timeouts=0, deliveries=['pending'],
                 payments=[{'id': str(uuid.UUID(int=i+100)), 'method': 'transfer' if name.startswith('transfer') else 'cash', 'amount': '100.00', 'paid_at': 'capture' if paid else None, 'paid': paid, 'status': 'paid' if paid else 'pending'}], stock=[])
        b = copy.deepcopy(a)
        b.update(since_deadline=5, offers=0, status='cancelled', timeouts=1, deliveries=['cancelled'])
        if not paid:
            b['payments'][0]['status'] = 'cancelled'
        if name == 'claim_wins':
            b.update(status='rider_assigned', assigned=True, timeouts=0)
        if name == 'stock':
            a['stock'] = [dict(owner='grocery', item='item-x', product='x', stock=2, released=False, quantity=1)]
            b['stock'] = [dict(owner='grocery', item='item-x', product='x', stock=3, released=True, quantity=1)]
        before[name], after[name] = a, b
    repeat = copy.deepcopy(after)
    for r in repeat.values():
        r['since_deadline'] = 15
    return before, after, repeat


class InventoryReadinessTests(unittest.TestCase):
    def test_complete_catalog(self):
        ns['require_inventory_ready']([dict(name=str(i), ready=True) for i in range(9)])

    def test_missing_or_duplicate_trigger(self):
        for rows in ([dict(name=str(i), ready=True) for i in range(8)],
                     [dict(name='duplicate', ready=True) for i in range(9)]):
            with self.assertRaisesRegex(RuntimeError, 'Incomplete inventory'):
                ns['require_inventory_ready'](rows)

    def test_disabled_or_unsafe_trigger(self):
        rows = [dict(name=str(i), ready=True) for i in range(9)]
        rows[0] = dict(name='grocery_cancel_stock', ready=False)
        with self.assertRaisesRegex(RuntimeError, 'grocery_cancel_stock'):
            ns['require_inventory_ready'](rows)


class CronReadinessTests(unittest.TestCase):
    def setUp(self):
        self.job = dict(command="SELECT qg_private.run_pilot_rider_dispatch_tick();",
                        schedule="5 seconds", username="postgres", same_database=True,
                        local_endpoint=True)

    def test_direct_tick(self):
        ns["require_pilot_cron"]([self.job])

    def test_absent_tick_and_extra_dispatch(self):
        standalone = dict(self.job, command="SELECT public.qg_dispatch_rider_offers()")
        for rows in ([], [self.job, standalone]):
            with self.subTest(rows=rows), self.assertRaisesRegex(RuntimeError, "exactly one"):
                ns["require_pilot_cron"](rows)

    def test_wrong_destination_role_cadence_or_sql(self):
        for overrides, reason in (
            (dict(same_database=False), "Testing database"),
            (dict(local_endpoint=False), "localhost on the Testing server port"),
            (dict(local_endpoint=None), "localhost on the Testing server port"),
            (dict(username="authenticator"), "as postgres"),
            (dict(schedule="* * * * *"), "5 seconds"),
            (dict(command="SELECT 1; -- run_pilot_rider_dispatch_tick"), "tick directly"),
            (dict(command=self.job["command"] + " SELECT public.qg_dispatch_rider_offers()"), "tick directly"),
        ):
            with self.subTest(overrides=overrides), self.assertRaisesRegex(RuntimeError, reason):
                ns["require_pilot_cron"]([dict(self.job, **overrides)])


class SnapshotTests(unittest.TestCase):
    def test_good_snapshot_still_blocks_pilot(self):
        self.assertEqual(verify(*fixture())['pilot_acceptance'], 'BLOCKED')

    def test_individual_capture_assembly(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            data = fixture()
            for phase, rows in zip(('before', 'after', 'repeat'), data):
                for name, row in rows.items():
                    (root / f'{phase}.{name}.json').write_text(json.dumps({name: row}))
            self.assertEqual(read_phases(root), list(data))
            self.assertEqual(verify(*read_phases(root))['pilot_acceptance'], 'BLOCKED')
            (root / 'before.json').write_text('{}')
            with self.assertRaisesRegex(RuntimeError, 'Do not mix'):
                read_phases(root)

    def test_order_substitution(self):
        a, b, c = fixture()
        b['cash']['order_id'] = b['stock']['order_id']
        with self.assertRaisesRegex(RuntimeError, 'Fixture identity changed'):
            verify(a, b, c)

    def test_duplicate_order(self):
        a, b, c = fixture()
        a['cash']['order_id'] = a['stock']['order_id']
        with self.assertRaisesRegex(RuntimeError, 'distinct orders'):
            verify(a, b, c)

    def test_fractional_deadline(self):
        a, b, c = fixture()
        a['cash']['deadline_seconds'] = 599.9
        with self.assertRaisesRegex(RuntimeError, 'Deadline not 600'):
            verify(a, b, c)

    def test_repeat_notification(self):
        a, b, c = fixture()
        c['cash']['alerts'] += 1
        with self.assertRaisesRegex(RuntimeError, 'duplicated event'):
            verify(a, b, c)

    def test_repeat_payment(self):
        a, b, c = fixture()
        c['cash']['payments'][0]['status'] = 'pending'
        with self.assertRaisesRegex(RuntimeError, 'Terminal delivery/payment'):
            verify(a, b, c)

    def test_late_terminalization(self):
        a, b, c = fixture()
        b['cash']['since_deadline'] = 7
        with self.assertRaisesRegex(RuntimeError, 'Capture at 599'):
            verify(a, b, c)

    def test_payment_substitution(self):
        a, b, c = fixture()
        for phase in (b, c):
            phase['cash']['payments'][0]['id'] = 'replacement'
        with self.assertRaisesRegex(RuntimeError, 'Payment identity'):
            verify(a, b, c)

    def test_amount_changed(self):
        a, b, c = fixture()
        for phase in (b, c):
            phase['transfer_paid']['payments'][0]['amount'] = '1.00'
        with self.assertRaisesRegex(RuntimeError, 'Payment identity'):
            verify(a, b, c)

    def test_unrelated_payment_channel_does_not_satisfy_scenario(self):
        for name, wrong_method in (("cash", "transfer"), ("transfer_unpaid", "cash"),
                                   ("transfer_paid", "cash")):
            with self.subTest(scenario=name):
                phases = fixture()
                for phase in phases:
                    phase[name]["payments"][0]["method"] = wrong_method
                with self.assertRaisesRegex(RuntimeError, "Expected payment channel"):
                    verify(*phases)

    def test_unrelated_capture_does_not_satisfy_paid_transfer(self):
        phases = fixture()
        for phase in phases:
            trade = phase["transfer_paid"]["payments"]
            trade.append(dict(trade[0], id="other-payment", method="cash"))
            trade[0].update(paid=False, paid_at=None, status="pending")
        with self.assertRaisesRegex(RuntimeError, "Paid transfer fixture required"):
            verify(*phases)

    def test_bank_transfer_is_same_channel(self):
        phases = fixture()
        for phase in phases:
            phase["transfer_paid"]["payments"][0]["method"] = "bank_transfer"
        self.assertEqual(verify(*phases)["snapshot_checks"], "PASS")

    def test_generic_reservation(self):
        phases = fixture()
        for phase in phases:
            phase['stock']['stock'][0]['owner'] = 'generic'
        self.assertEqual(verify(*phases)['snapshot_checks'], 'PASS')

    def test_missing_reservation_owner(self):
        phases = fixture()
        for phase in phases:
            del phase['stock']['stock'][0]['owner']
        with self.assertRaisesRegex(RuntimeError, 'Missing or invalid reservation owner'):
            verify(*phases)

    def test_reservation_owner_changed(self):
        a, b, c = fixture()
        for phase in (b, c):
            phase['stock']['stock'][0]['owner'] = 'generic'
        with self.assertRaisesRegex(RuntimeError, 'Reservation identity'):
            verify(a, b, c)

    def test_reservation_substitution(self):
        a, b, c = fixture()
        for phase in (b, c):
            phase['stock']['stock'][0]['item'] = 'replacement'
        with self.assertRaisesRegex(RuntimeError, 'Reservation identity'):
            verify(a, b, c)

    def test_reservation_quantity_changed(self):
        a, b, c = fixture()
        for phase in (b, c):
            phase['stock']['stock'][0]['quantity'] = 2
        with self.assertRaisesRegex(RuntimeError, 'Reservation identity'):
            verify(a, b, c)

    def test_missing_product_stock(self):
        a, b, c = fixture()
        for phase in (b, c):
            phase['stock']['stock'][0]['stock'] = None
        with self.assertRaisesRegex(RuntimeError, 'missing stock'):
            verify(a, b, c)

    def test_paid_evidence_erased(self):
        a, b, c = fixture()
        for phase in (b, c):
            phase['transfer_paid']['payments'][0]['paid'] = False
        with self.assertRaisesRegex(RuntimeError, 'Paid transfer evidence erased'):
            verify(a, b, c)


if __name__ == '__main__':
    unittest.main()
