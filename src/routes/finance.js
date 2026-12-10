const router = require('express').Router();
const { query } = require('../db');
const { ah } = require('../utils');
const { requireRole } = require('../middleware/auth');
const { addisToday, addDaysIso, gregIsoToEth, ethToGregIso, daysInEthMonth } = require('../ethiopian');

router.use(...requireRole('owner'));

// Revenue = sum(qty * sold price)      (by the sold date the admin entered)
// Cost    = sum(qty * buying price)    (cost of the goods that were sold)
// Profit  = revenue - cost
// Stock spend = buying price of stock added (product created / edited / restocked), by the day it was added
async function summarize(from, to) {
  const s = await query(
    `select coalesce(sum(qty * unit_price), 0) as revenue,
            coalesce(sum(qty * unit_cost), 0) as cogs,
            coalesce(sum(qty), 0) as units,
            count(*) as sales
     from sales
     where ($1::date is null or sold_at >= $1::date) and ($2::date is null or sold_at <= $2::date)`,
    [from, to]
  );
  const k = await query(
    `select coalesce(sum(delta * unit_cost), 0) as spend, coalesce(sum(delta), 0) as units
     from stock_log
     where delta > 0
       and ($1::date is null or (created_at at time zone 'Africa/Addis_Ababa')::date >= $1::date)
       and ($2::date is null or (created_at at time zone 'Africa/Addis_Ababa')::date <= $2::date)`,
    [from, to]
  );
  const r = s.rows[0];
  return {
    from,
    to,
    revenue: r.revenue,
    cost: r.cogs,
    profit: r.revenue - r.cogs,
    units: r.units,
    sales: r.sales,
    stockSpend: k.rows[0].spend,
    stockUnits: k.rows[0].units,
  };
}

router.get(
  '/summary',
  ah(async (req, res) => {
    const today = addisToday();
    const eth = gregIsoToEth(today);
    const monthFrom = ethToGregIso(eth.y, eth.m, 1);
    const monthTo = ethToGregIso(eth.y, eth.m, daysInEthMonth(eth.y, eth.m));
    const [t, w, m, a] = await Promise.all([
      summarize(today, today),
      summarize(addDaysIso(today, -6), today),
      summarize(monthFrom, monthTo),
      summarize(null, null),
    ]);
    res.json({ today: t, week: w, month: { ...m, eth: { y: eth.y, m: eth.m } }, all: a, date: today });
  })
);

router.get(
  '/daily',
  ah(async (req, res) => {
    const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 30));
    const today = addisToday();
    const { rows } = await query(
      `select d::date::text as day,
              coalesce(s.revenue, 0) as revenue, coalesce(s.cogs, 0) as cost,
              coalesce(s.units, 0) as units, coalesce(k.spend, 0) as stock_spend
       from generate_series($1::date, $2::date, interval '1 day') d
       left join (
         select sold_at, sum(qty * unit_price) as revenue, sum(qty * unit_cost) as cogs, sum(qty) as units
         from sales group by sold_at
       ) s on s.sold_at = d::date
       left join (
         select (created_at at time zone 'Africa/Addis_Ababa')::date as day, sum(delta * unit_cost) as spend
         from stock_log where delta > 0 group by 1
       ) k on k.day = d::date
       order by d desc`,
      [addDaysIso(today, -(days - 1)), today]
    );
    res.json(rows.map((r) => ({ ...r, profit: r.revenue - r.cost })));
  })
);

module.exports = router;
