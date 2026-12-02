-- Invariantes del ledger. Todas las consultas deben regresar 0 filas.
\echo '1) Saldo materializado = suma del ledger'
SELECT b.merchant_id, b.currency_code, b.balance_minor, coalesce(sum(CASE l.entry_type WHEN 'CREDIT' THEN l.net_minor ELSE -l.net_minor END),0) AS ledger
  FROM merchant_balance b LEFT JOIN ledger_entry l USING (merchant_id, currency_code)
 GROUP BY 1,2,3 HAVING b.balance_minor <> coalesce(sum(CASE l.entry_type WHEN 'CREDIT' THEN l.net_minor ELSE -l.net_minor END),0);
\echo '2) Ningún DEBIT sin su CREDIT'
SELECT d.payment_id FROM ledger_entry d WHERE d.entry_type = 'DEBIT'
   AND NOT EXISTS (SELECT 1 FROM ledger_entry c WHERE c.payment_id = d.payment_id AND c.entry_type = 'CREDIT');
\echo '3) Ningún evento aplicado dos veces'
SELECT event_id, count(*) FROM ledger_entry GROUP BY 1 HAVING count(*) > 1;
