-- Required before enabling scoped enrollment. Original full/legacy RPCs are retained.
delete from qg_private.admin_rpc_ingress_allowlist where rpc_name in ('qg_admin_ticket_action','qg_admin_ugc_report_action','qg_admin_ugc_reports_page');
