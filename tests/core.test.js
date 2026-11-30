/* 交易核心逻辑离线测试：node tests/core.test.js */
const C = require('../web/core.js');

let pass = 0, fail = 0;
function eq(actual, expect, label, tol = 1e-6) {
  const ok = Math.abs(actual - expect) <= tol;
  if (ok) { pass++; } else { fail++; console.log(`FAIL ${label}: got ${actual}, expect ${expect}`); }
}
function ok(cond, label) {
  if (cond) pass++; else { fail++; console.log(`FAIL ${label}`); }
}

/* 1. 手续费 */
const fb = C.fees('buy', 10, 1000);
eq(fb.amount, 10000, '买入金额');
eq(fb.commission, 5, '最低佣金 5 元');
eq(fb.transfer, 0.1, '过户费 万0.1');
eq(fb.stamp, 0, '买入无印花税');
eq(fb.total, 5.1, '买入总费用');

const fs = C.fees('sell', 10, 1000);
eq(fs.stamp, 5, '卖出印花税 千0.5');
eq(fs.total, 10.1, '卖出总费用');

const big = C.fees('buy', 100, 10000);   // 100 万，佣金按万2.5 = 250
eq(big.commission, 250, '大额佣金按费率');

/* 2. 买入与 T+1 */
let s = C.newState(1000000);
eq(s.cash, 1000000, '初始资金');
let err = C.checkOrder(s, 'buy', 'sh600519', 10, 1000);
ok(err === null, '合法买单通过校验');

const t = C.execute(s, 'buy', 'sh600519', '贵州茅台', 10, 1000);
eq(t.amount, 10000, '成交金额');
eq(s.cash, 989994.9, '买入后现金');
eq(s.positions['sh600519'].qty, 1000, '持仓数量');
eq(s.positions['sh600519'].available, 0, 'T+1 当日不可卖');
eq(s.positions['sh600519'].cost, 10.005, '成本含费用');

err = C.checkOrder(s, 'sell', 'sh600519', 11, 1000);
ok(err !== null, '当日买入不可卖被拦截');

ok(C.rollDay(s, '2099-01-01') === true, '跨日滚动生效');
eq(s.positions['sh600519'].available, 1000, '次日全部可卖');

/* 3. 卖出结算 */
const before = s.cash;
const ts = C.execute(s, 'sell', 'sh600519', '贵州茅台', 11, 1000);
eq(s.cash, C.round2(before + 11000 - 10.61), '卖出后现金');
eq(ts.realized, 984.39, '卖出实现盈亏');
ok(!s.positions['sh600519'], '清仓后删除持仓');

/* 4. 可买数量 */
let s2 = C.newState(100000);
const q = C.maxBuyQty(s2, 10);
ok(q > 0 && q % 100 === 0, '可买数量为整手');
ok(10 * q + C.fees('buy', 10, q).total <= s2.cash, '可买数量不超过资金承受力');

/* 5. 限价单撮合 */
let s3 = C.newState(100000);
const r = C.placeLimit(s3, 'buy', 'sz000001', '平安银行', 10.0, 100);
ok(!r.error && r.order.status === 'pending', '挂单成功');

let filled = C.matchOrders(s3, { 'sz000001': { price: 10.5 } });
eq(filled.length, 0, '价格未到不成交');

filled = C.matchOrders(s3, { 'sz000001': { price: 9.98 } });
eq(filled.length, 1, '价格到达后成交');
eq(filled[0].trade.price, 10.0, '限价单按委托价成交');
ok(s3.orders[0].status === 'filled', '委托状态为已成交');

/* 5b. 排队撮合：仅触及不成交，穿越才成交，且部分成交 */
let s7 = C.newState(1000000);
const r7 = C.placeLimit(s7, 'buy', 'sz000001', '平安银行', 10.0, 1000);
ok(!r7.error, '大额挂单成功');
eq(C.matchOrders(s7, { 'sz000001': { price: 10.0 } }).length, 0, '价格仅触及不成交（排队）');
const half = C.matchOrders(s7, { 'sz000001': { price: 9.99 } });
eq(half.length, 1, '穿越后部分成交');
eq(half[0].trade.qty, 500, '首轮成交剩余量的一半');
ok(s7.orders[0].status === 'partial', '委托状态为部分成交');
eq(s7.orders[0].filled, 500, '累计成交 500 股');
const rest = C.matchOrders(s7, { 'sz000001': { price: 9.99 } });
eq(rest[0].trade.qty, 200, '第二轮继续成交（250 股向下取整到 200）');

/* 5c. 滑点：买入向上取整、卖出向下取整，永远对交易者不利 */
eq(C.marketFill('buy', 10), 10.01, '买入滑点向上取整');
eq(C.marketFill('sell', 10), 9.99, '卖出滑点向下取整');
eq(C.marketFill('buy', 10.5), 10.52, '买入滑点保留到分');
ok(C.marketFill('buy', 10) > 10 && C.marketFill('sell', 10) < 10, '滑点方向始终不利');

/* 5d. 涨跌停校验 */
let s8 = C.newState(100000);
ok(C.checkOrder(s8, 'buy', 'sz000001', 11, 100, { limitUp: 10.5 }) !== null, '高于涨停价被拦截');
ok(C.checkOrder(s8, 'sell', 'sz000001', 8, 100, { limitDown: 9.0 }) !== null, '低于跌停价被拦截');
ok(C.checkOrder(s8, 'buy', 'sz000001', 10.4, 100, { limitUp: 10.5 }) === null, '涨停价内可挂单');

/* 5e. 杠杆与配资 */
const s9 = C.newState(1000000, 3);
eq(s9.principal, 1000000, '本金');
eq(s9.leverage, 3, '杠杆倍数');
eq(s9.debt, 2000000, '配资负债 = 本金 × (杠杆−1)');
eq(s9.cash, 3000000, '可动用资金 = 本金 + 配资');
let p9 = C.portfolio(s9, {});
eq(p9.total, 1000000, '开局净资产 = 本金');
eq(p9.marginRatio, 1.5, '开局维持担保比例 150%');
eq(p9.returnPct, 0, '开局收益率 0');

const fee = C.accrueInterest(s9, '2099-01-11');
ok(fee > 0, '跨日计提利息');
ok(s9.interest === fee, '累计利息记账');
ok(s9.cash < 3000000, '利息从现金扣除');

const s10 = C.newState(1000000, 1);
eq(s10.debt, 0, '不加杠杆无负债');
eq(C.portfolio(s10, {}).marginRatio, 0, '无负债不计算担保比例');

/* 5f. 强制平仓与穿仓 */
const s11 = C.newState(1000000, 3);
C.execute(s11, 'buy', 'sh600519', '贵州茅台', 600, 4700);
const pf11 = C.portfolio(s11, { 'sh600519': { price: 400 } });
ok(pf11.marginRatio < C.CFG.marginCall, '担保比例跌破平仓线');
const liq = C.forceLiquidate(s11, { 'sh600519': { price: 400 } }, pf11.marginRatio);
ok(liq.trades.length > 0, '强平产生成交');
eq(Object.keys(s11.positions).length, 0, '强平后无持仓');
eq(s11.debt, 0, '强平后负债结清');
ok(s11.over && s11.over.ratio > 0, '记录强平结算信息');
ok(s11.cash > 0, '未穿仓时剩余净资产保留');
ok(C.checkOrder(s11, 'buy', 'sh600519', 400, 100) !== null, '强平后禁止下单');

const s12 = C.newState(1000000, 10);
C.execute(s12, 'buy', 'sh600519', '贵州茅台', 600, 16000);
const pf12 = C.portfolio(s12, { 'sh600519': { price: 400 } });
const liq2 = C.forceLiquidate(s12, { 'sh600519': { price: 400 } }, pf12.marginRatio);
ok(liq2.net <= 0, '穿仓时净资产为负');
ok(s12.over.shortfall > 0, '记录穿仓欠款');
eq(s12.cash, 0, '穿仓后账户归零');
eq(C.portfolio(s12, {}).total, 0, '穿仓后总资产为 0');

/* 6. 撤单 */
let s4 = C.newState(100000);
const r2 = C.placeLimit(s4, 'buy', 'sz000001', '平安银行', 9.0, 100);
ok(C.cancelOrder(s4, r2.order.id), '撤单成功');
ok(s4.orders[0].status === 'cancelled', '撤单状态');
ok(!C.cancelOrder(s4, r2.order.id), '重复撤单失败');

/* 7. 账户概览 */
let s5 = C.newState(1000000);
C.execute(s5, 'buy', 'sh600519', '贵州茅台', 100, 1000);
const p = C.portfolio(s5, { 'sh600519': { price: 110 } });
eq(p.marketValue, 110000, '持仓市值');
eq(p.total, C.round2(s5.cash + 110000), '总资产 = 现金 + 市值');
eq(p.floatPnl, C.round2(110000 - s5.positions['sh600519'].cost * 1000), '浮动盈亏');
ok(p.returnPct !== 0, '收益率有值');

/* 8. 资金曲线打点节流 */
let s6 = C.newState(100000);
ok(C.recordEquity(s6, 100000, true), '强制打点');
ok(!C.recordEquity(s6, 100100, false), '60 秒内不重复打点');
eq(s6.equity.length, 1, '资金曲线点数');

/* 9. 交易时段 */
const morning = new Date(2026, 10, 27, 10, 0);   // 周五
ok(C.marketPhase(morning).open, '周五 10:00 开市');
const noon = new Date(2026, 10, 27, 12, 0);
ok(!C.marketPhase(noon).open, '午间休市');
const weekend = new Date(2026, 10, 28, 10, 0);   // 周六
ok(!C.marketPhase(weekend).open, '周末休市');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
