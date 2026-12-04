export const MAX_ANNUAL_INTEREST_RATE = 20;
export const ALLOWED_EMI_DURATIONS = [6, 12, 18, 24, 36, 48, 60];

export function calculateReducingBalanceEmi({
  solarCost = 0,
  downPayment = 0,
  loanAmount = null,
  annualInterestRate = 12,
  durationMonths = 24,
  startDate = null
} = {}) {
  const cost = Math.max(0, Number(solarCost) || 0);
  const down = Math.max(0, Number(downPayment) || 0);
  const rawPrincipal = loanAmount !== null && loanAmount !== undefined
    ? Number(loanAmount)
    : Math.max(0, cost - down);
  const principal = Math.max(0, Math.round(rawPrincipal * 100) / 100);

  const rate = Number(annualInterestRate);
  if (!Number.isFinite(rate) || rate < 0 || rate > MAX_ANNUAL_INTEREST_RATE) {
    return {
      valid: false,
      error: `Annual interest rate must be between 0% and ${MAX_ANNUAL_INTEREST_RATE}% per annum.`,
      principal,
      annualInterestRate: rate,
      durationMonths: Number(durationMonths) || 12,
      monthlyEmi: 0,
      totalInterest: 0,
      totalRepayment: 0,
      remainingBalance: principal,
      schedule: []
    };
  }

  const n = Math.max(1, Math.min(120, Math.trunc(Number(durationMonths) || 12)));
  if (principal <= 0) {
    return {
      valid: true,
      error: '',
      solarCost: cost,
      downPayment: down,
      principal: 0,
      annualInterestRate: rate,
      monthlyRatePct: Math.round((rate / 12) * 10000) / 10000,
      durationMonths: n,
      monthlyEmi: 0,
      totalInterest: 0,
      totalRepayment: 0,
      remainingBalance: 0,
      schedule: []
    };
  }

  const principalPaise = Math.round(principal * 100);
  const r = rate / 1200;
  let emiPaise = 0;
  if (r === 0) {
    emiPaise = Math.round(principalPaise / n);
  } else {
    const factor = Math.pow(1 + r, n);
    emiPaise = Math.round((principalPaise * r * factor) / (factor - 1));
  }

  const baseDate = startDate ? new Date(startDate) : new Date();
  let remainingPaise = principalPaise;
  const schedule = [];
  let totalInterestPaise = 0;

  for (let i = 1; i <= n; i++) {
    const due = new Date(baseDate.getFullYear(), baseDate.getMonth() + i, baseDate.getDate());
    const yyyy = due.getFullYear();
    const mm = String(due.getMonth() + 1).padStart(2, '0');
    const dd = String(due.getDate()).padStart(2, '0');
    const dueDate = `${yyyy}-${mm}-${dd}`;

    const interestForMonthPaise = r === 0 ? 0 : Math.round(remainingPaise * r);
    let currentEmiPaise = emiPaise;
    let principalForMonthPaise = currentEmiPaise - interestForMonthPaise;

    if (i === n) {
      principalForMonthPaise = remainingPaise;
      currentEmiPaise = principalForMonthPaise + interestForMonthPaise;
    } else if (principalForMonthPaise > remainingPaise) {
      principalForMonthPaise = remainingPaise;
      currentEmiPaise = principalForMonthPaise + interestForMonthPaise;
    }

    remainingPaise = Math.max(0, remainingPaise - principalForMonthPaise);
    totalInterestPaise += interestForMonthPaise;

    schedule.push({
      emiNumber: i,
      dueDate,
      emiAmount: currentEmiPaise / 100,
      principalPaid: principalForMonthPaise / 100,
      interestPaid: interestForMonthPaise / 100,
      remainingBalance: remainingPaise / 100
    });
  }

  const totalRepaymentPaise = principalPaise + totalInterestPaise;

  return {
    valid: true,
    error: '',
    solarCost: Math.round(cost * 100) / 100,
    downPayment: Math.round(down * 100) / 100,
    principal: principalPaise / 100,
    annualInterestRate: rate,
    monthlyRatePct: Math.round((rate / 12) * 10000) / 10000,
    durationMonths: n,
    monthlyEmi: emiPaise / 100,
    totalInterest: totalInterestPaise / 100,
    totalRepayment: totalRepaymentPaise / 100,
    remainingBalance: principalPaise / 100,
    schedule
  };
}

export function formatInterestRateLabel(customerOrRate, explicitType = null) {
  if (typeof customerOrRate === 'object' && customerOrRate !== null) {
    const rate = Number(customerOrRate.interestRate ?? customerOrRate.annualInterestRate ?? 0);
    const type = customerOrRate.interestRateType || explicitType || 'monthly';
    if (type === 'annual') {
      return `${rate}% p.a.`;
    }
    const annualEquiv = customerOrRate.annualInterestRate !== undefined
      ? Number(customerOrRate.annualInterestRate)
      : Math.round(rate * 12 * 100) / 100;
    return `${rate}% / mo (~${annualEquiv}% p.a.)`;
  }
  const num = Number(customerOrRate || 0);
  return explicitType === 'annual' ? `${num}% p.a.` : `${num}% / mo`;
}
