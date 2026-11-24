/**
 * Intelligent Solar & Fintech AI Engines for MRS SOLAR
 * Provides high-precision rule, financial calculation, and NLP fallbacks
 * ensuring 100% availability even when external cloud AI services are offline.
 */

import { findMatchingCustomer } from './customerResolver.js';
import { getDefaultSubsidyDetails } from './subsidyHelper.js';

/**
 * Intelligent Solar Inverter & Health Diagnostics
 */
export function generateSolarDiagnostics({
  solarCapacity = 3,
  currentKw = 0,
  dailyKwh = 0,
  gridVoltage = 230,
  inverterTemp = 42,
  weather = 'Sunny',
  lang = 'en'
}) {
  const cap = Number(solarCapacity) || 3;
  const current = Number(currentKw) || 0;
  const daily = Number(dailyKwh) || 0;
  const voltage = Number(gridVoltage) || 230;
  const temp = Number(inverterTemp) || 42;

  // Tamil Nadu average daily solar insolation: ~4.4 kWh per kW peak
  const expectedDailyKwh = +(cap * 4.4).toFixed(1);
  const hourOfDay = new Date().getHours();

  // Expected progress throughout the daylight hours (6 AM to 6 PM)
  let daylightFactor = 1.0;
  if (hourOfDay >= 6 && hourOfDay <= 18) {
    const peakHourDist = Math.abs(hourOfDay - 12);
    daylightFactor = Math.max(0.2, (1 - (peakHourDist / 7)));
  }

  const expectedProgressKwh = +(expectedDailyKwh * daylightFactor).toFixed(1);
  const efficiencyScore = Math.min(100, Math.max(30, Math.round((daily / (expectedProgressKwh || 1)) * 95)));

  let status = 'Optimal';
  let badgeColor = 'emerald';
  let titleEn = 'Peak Performance';
  let titleTa = 'உச்சக்கட்ட செயல்திறன்';
  let issues = [];
  let tipsEn = [];
  let tipsTa = [];

  // Check Grid Voltage Anomaly (Standard TN grid: 220V - 245V)
  if (voltage > 250) {
    issues.push('High AC Grid Voltage (Potential Inverter Curtailment / Trip)');
    tipsEn.push(`Grid voltage is high (${voltage}V). Ensure AC breaker connections are secure.`);
    tipsTa.push(`மின் கட்டமைப்பு மின்னழுத்தம் அதிகம் (${voltage}V). AC இணைப்புகளை சரிபார்க்கவும்.`);
    status = 'Needs Attention';
    badgeColor = 'amber';
  } else if (voltage < 200) {
    issues.push('Low AC Grid Voltage');
    tipsEn.push(`Grid voltage is low (${voltage}V), which may limit active solar export.`);
    tipsTa.push(`குறைந்த மின்னழுத்தம் (${voltage}V) சோலார் ஏற்றுமதியை குறைக்கலாம்.`);
  }

  // Check Inverter Temperature (Ideal < 55°C, Warning > 65°C)
  if (temp > 65) {
    issues.push('Elevated Heat-Sink Temperature');
    tipsEn.push(`Inverter temperature (${temp}°C) is above optimal range. Ensure ventilation area is clear.`);
    tipsTa.push(`இன்வெர்ட்டர் வெப்பநிலை (${temp}°C) அதிகமாக உள்ளது. காற்று புகும் வசதியை சரிபார்க்கவும்.`);
    status = 'Warning';
    badgeColor = 'rose';
  }

  // Check Panel Dust / Soiling Loss
  if (efficiencyScore < 75 && weather.toLowerCase().includes('sun')) {
    issues.push('Soiling / Dust Shading Detected');
    tipsEn.push('Estimated generation is ~18% lower than expected for clear sunshine. Clean PV panel glass with fresh water early in the morning.');
    tipsTa.push('தூசி அல்லது நிழல் காரணமாக உற்பத்தி 18% குறைந்துள்ளது. காலையில் சோலார் பேனல்களை நன்னீரால் சுத்தம் செய்யவும்.');
    status = 'Needs Attention';
    badgeColor = 'amber';
  }

  if (tipsEn.length === 0) {
    tipsEn.push(`System is performing exceptionally. Generating ~${(daily).toFixed(1)} units today against benchmark ${expectedDailyKwh} units.`);
    tipsTa.push(`சோலார் கட்டமைப்பு சிறப்பாக இயங்குகிறது. இன்று இதுவரை ${(daily).toFixed(1)} யூனிட்கள் உற்பத்தி செய்யப்பட்டுள்ளது.`);
  }

  const monthlyEstSavings = Math.round(expectedDailyKwh * 30 * 6.5); // Average ~₹6.5/unit TNEB slab credit

  return {
    score: efficiencyScore,
    status,
    badgeColor,
    title: lang === 'ta' ? titleTa : titleEn,
    expectedDailyKwh,
    actualDailyKwh: daily,
    monthlyProjectedUnits: Math.round(expectedDailyKwh * 30),
    monthlyEstSavings,
    detectedIssues: issues,
    recommendations: lang === 'ta' ? tipsTa : tipsEn,
    timestamp: new Date().toISOString()
  };
}

/**
 * Intelligent Conversational AI Knowledge Base
 * Deep bilingual (Tamil & English) domain expertise on Solar EPC, Loans, Customers & TNEB
 */
export function generateSmartChatResponse({
  message = '',
  language = 'en',
  customer = null,
  allCustomers = [],
  adminStats = null,
  role = 'public',
  customerTickets = [],
  allTickets = [],
  workerData = null,
  workerTasks = [],
  managerData = null
}) {
  const query = (message || '').toLowerCase().trim();
  const isTa = language === 'ta' || /[அ-ஹ]/.test(message);
  const userRole = role || 'public';

  // 1. Resolve Target Customer STRICTLY based on role permissions
  let targetCustomer = null;
  if (userRole === 'customer') {
    // Customer can ONLY access their own verified account
    targetCustomer = customer;
  } else if (userRole === 'admin' || userRole === 'manager') {
    // Admin and Manager have authorized directory lookup
    targetCustomer = customer || findMatchingCustomer(query, allCustomers);
  } else {
    // Public / Visitor and Worker have ZERO access to private customer records
    targetCustomer = null;
  }

  // 2. GREETINGS & POLITE CONVERSATIONAL OPENERS
  if (/^(hi|hello|hey|vanakkam|வணக்கம்|namaste|good morning|good afternoon|good evening|start|hoi|welcome)$/i.test(query.replace(/[^\w\u0B80-\u0BFF]/g, ''))) {
    if (isTa) {
      if (userRole === 'customer' && targetCustomer) {
        return `வணக்கம் ${targetCustomer.fullName || ''}! நான் உங்கள் தனிப்பட்ட MRS SOLAR AI உதவியாளர். உங்கள் ${targetCustomer.solarCapacity || 3} kW சோலார் கட்டமைப்பு, EMI தவணை தேதி அல்லது TNEB பில் சேமிப்பு பற்றி என்ன அறிய விரும்புகிறீர்கள்?`;
      }
      if (userRole === 'worker') {
        return `வணக்கம் ${workerData?.fullName || 'களப்பணியாளரே'}! நான் உங்கள் களப் பொறியியல் AI Copilot. 5-புள்ளி நெட்-மீட்டர் கமிஷனிங், எர்த்திங் சோதனை (< 5Ω) அல்லது இன்வெர்ட்டர் பழுது குறியீடுகள் (E01-E04) பற்றி என்னிடம் கேட்கலாம்.`;
      }
      if (userRole === 'manager') {
        return `வணக்கம் ${managerData?.profile?.fullName || 'குழு மேலாளரே'}! நான் உங்கள் செயல்பாட்டு AI Copilot. களப்பணியாளர் பணிகள், திறந்த வாடிக்கையாளர் புகார்கள் அல்லது உபகரண இருப்பு நிலை குறித்து கேட்கலாம்.`;
      }
      if (userRole === 'admin') {
        return `வணக்கம் தலைவர் அவர்களே! நான் உங்கள் நிர்வாக AI Copilot. நிறுவனத்தின் மொத்த வசூல், திட்டப் பகுப்பாய்வு அல்லது வாடிக்கையாளர் நிலவரம் குறித்து கேட்கலாம்.`;
      }
      return `வணக்கம்! MRS SOLAR-க்கு உங்களை வரவேற்கிறோம். நான் உங்கள் சோலார் மற்றும் மானிய வழிகாட்டி. கூரை சோலார் அமைப்புகள், PM சூர்யா கர் ₹78,000 மத்திய அரசு மானியம், குறைந்த கடன் தவணை (EMI) திட்டங்கள் அல்லது எங்கள் அலுவலக தொடர்பு விவரங்கள் குறித்து கேட்கலாம்.`;
    }

    if (userRole === 'customer' && targetCustomer) {
      return `Hello ${targetCustomer.fullName || 'there'}! I am your Personal Solar Copilot. How can I assist you with your ${targetCustomer.solarCapacity || 3} kW solar system, upcoming EMI installment, or power generation today?`;
    }
    if (userRole === 'worker') {
      return `Hello ${workerData?.fullName || 'Field Technician'}! I am your Engineering & Safety Copilot. Ask me about the 5-point net-meter commissioning checklist, chemical earthing testing (< 5Ω), or inverter fault codes.`;
    }
    if (userRole === 'manager') {
      return `Hello Manager ${managerData?.profile?.fullName || ''}! I am your Operations Copilot. Inquire about team task allocation, open support tickets, or inventory levels.`;
    }
    if (userRole === 'admin') {
      return `Welcome Owner/Admin! I am your Executive AI Copilot. Ask about overall portfolio collections, overdue customer accounts, or financial metrics.`;
    }
    return `Hello! Welcome to MRS SOLAR. I am your 24/7 Solar & Subsidy Guide. Ask me about rooftop solar savings, PM Surya Ghar central subsidies (up to ₹78,000), bank loan EMI plans, or office contact details. If you have an account, please log in to access your personal dashboard!`;
  }

  // 3. APPRECIATION / ACKNOWLEDGEMENT (e.g. "thanks", "ok", "super")
  if (/^(thanks|thank you|ok|okay|super|great|good|fine|got it|understood|நன்றி|சரி|சூப்பர்)$/i.test(query.replace(/[^\w\u0B80-\u0BFF]/g, ''))) {
    return isTa
      ? `மகிழ்ச்சி! MRS SOLAR பற்றிய வேறு ஏதேனும் விவரங்கள் தேவைப்பட்டால் தயங்காமல் கேளுங்கள்.`
      : `You're welcome! Feel free to ask if you need any assistance with rooftop solar systems, subsidies, or technical questions.`;
  }

  // 3b. PUBLIC PRIVACY GUARD: Block unauthenticated users from probing customer names or directories
  if (userRole === 'public') {
    if (
      /(who is|profile of|account of|details for|status for|show customer|list customer|all customer|வாடிக்கையாளர்|பட்டியல்|யார்)/i.test(query) &&
      !/(calculator|calculate|cost|price|quote|how much|kw|subsidy|emi for \d+|loan for \d+|how to pay|contact|office|address|helpline|phone)/i.test(query)
    ) {
      return isTa
        ? `🔒 **வாடிக்கையாளர் தரவு பாதுகாப்பு**: தனிநபர் சோலார் கணக்குகள் மற்றும் நிதி விவரங்கள் ரகசியமாக வைக்கப்பட்டுள்ளன. உங்கள் தனிப்பட்ட கணக்கை அணுக MRS SOLAR வாடிக்கையாளர் அல்லது பணியாளர் கணக்கில் உள்நுழையவும்.`
        : `🔒 **Privacy & Data Security**: Individual customer accounts, solar installations, and loan details are strictly confidential. Please sign in to your MRS SOLAR customer or staff account to access personal account details.`;
    }
  }

  // 4. AFFORDABLE SOLAR LOAN & EMI CALCULATIONS (Public & General queries)
  // Matches "tell me about the emi for 1000", "emi for 1000", "emi for 1500", "solar loan", "emi options", etc.
  if (
    /(?:emi|loan|monthly|installment|தவணை|கடன்)\s*(?:for|of|amount)?\s*(?:rs\.?|inr|₹)?\s*(\d{3,6})/i.test(query) ||
    /(?:tell me about the emi|tell me about emi|how does emi work|solar loan emi|loan options|emi plans|குறைந்த தவணை|மாத தவணை)/i.test(query)
  ) {
    if (!targetCustomer || userRole === 'public') {
      const emiMatch = query.match(/(?:for|of|amount|₹|rs\.?)\s*(\d{3,6})/i);
      const targetBudget = emiMatch ? parseInt(emiMatch[1], 10) : 1000;

      if (isTa) {
        return `☀️ **குறைந்த மாதாந்திர தவணையில் (EMI) கூரை சோலார் அமைக்கும் திட்டம்**:

நீங்கள் குறிப்பிட்ட மாதத் தவணை: **~₹${targetBudget.toLocaleString('en-IN')} / மாதம்**

💡 **மத்திய அரசு PM சூர்யா கர் மானியம் கழித்த பின் உத்தேச EMI மற்றும் EB சேமிப்பு விவரங்கள்**:
• **1 kW கூரை சோலார்**:
  - மொத்த திட்ட மதிப்பு: ~₹70,000
  - PM சூர்யா கர் நேரடி மத்திய மானியம்: **-₹30,000**
  - **நிகர கடன் தொகை: ~₹40,000**
  - **மாதாந்திர தவணை (EMI)**: **~₹1,200/மாதம்** (36 மாத கடன் @ ~7% p.a.)
  - மாதாந்திர EB பில் சேமிப்பு: **~₹800 - ₹1,000 / மாதம்**

• **2 kW கூரை சோலார்**:
  - மொத்த திட்ட மதிப்பு: ~₹1,35,000
  - PM சூர்யா கர் நேரடி மத்திய மானியம்: **-₹60,000**
  - **நிகர கடன் தொகை: ~₹75,000**
  - **மாதாந்திர தவணை (EMI)**: **~₹1,480/மாதம்** (60 மாத கடன் @ ~7% p.a.)
  - மாதாந்திர EB பில் சேமிப்பு: **~₹1,700 - ₹2,000 / மாதம்**

• **3 kW கூரை சோலார் (வீடுகளுக்கு மிகவும் பரிந்துரைக்கப்படுவது)**:
  - மொத்த திட்ட மதிப்பு: ~₹1,95,000
  - PM சூர்யா கர் அதிகபட்ச மத்திய மானியம்: **-₹78,000**
  - **நிகர கடன் தொகை: ~₹1,17,000**
  - **மாதாந்திர தவணை (EMI)**: **~₹1,750/மாதம்** (7 ஆண்டுகள்) அல்லது **~₹1,350/மாதம்** (10 ஆண்டுகள்)
  - மாதாந்திர EB பில் சேமிப்பு: **~₹2,500 - ₹3,500 / மாதம்**

🏦 **தேசியமயமாக்கப்பட்ட வங்கி சோலார் கடன் சிறப்பம்சங்கள்**:
1. **எந்தவித அடமானமும் தேவையில்லை (Zero Collateral)**.
2. **குறைந்த வட்டி விகிதம்**: SBI, Canara Bank, Indian Bank, PNB மூலம் ~7% p.a.
3. **சோலார் தானாகவே செலவை ஈடுசெய்கிறது**: சோலார் மூலம் மிச்சமாகும் மின்சாரக் கட்டணம் மாதாந்திர EMI தொகையை விட அதிகம் என்பதால் உங்கள் பாக்கெட்டிலிருந்து கூடுதல் செலவு இல்லை!

ஏற்கனவே வாடிக்கையாளராக இருந்தால் உங்கள் குறிப்பிட்ட தவணையை அறிய உள்நுழையவும். புதிய சோலார் நிறுவ எங்களை அழைக்கவும்: 📞 **+91 80724 54996**.`;
      }

      return `☀️ **Affordable Rooftop Solar Financing & EMI Breakdown**:

Based on an affordable target budget of **~₹${targetBudget.toLocaleString('en-IN')} / month**:

💡 **System Sizes, PM Surya Ghar Subsidies & Monthly EMI**:
• **1 kW Rooftop Solar**:
  - Turnkey EPC Cost: ~₹70,000
  - PM Surya Ghar Direct Central Subsidy: **-₹30,000**
  - **Net Financed Amount: ~₹40,000**
  - **Monthly EMI**: **~₹1,200 / month** (36-month tenure @ ~7% p.a.)
  - Monthly TNEB Bill Savings: ~₹800 – ₹1,000 / month

• **2 kW Rooftop Solar**:
  - Turnkey EPC Cost: ~₹1,35,000
  - PM Surya Ghar Direct Central Subsidy: **-₹60,000**
  - **Net Financed Amount: ~₹75,000**
  - **Monthly EMI**: **~₹1,480 / month** (60-month tenure @ ~7% p.a.)
  - Monthly TNEB Bill Savings: ~₹1,700 – ₹2,000 / month

• **3 kW Rooftop Solar (Recommended for Most Homes)**:
  - Turnkey EPC Cost: ~₹1,95,000
  - PM Surya Ghar Maximum Direct Subsidy: **-₹78,000**
  - **Net Financed Amount: ~₹1,17,000**
  - **Monthly EMI**: **~₹1,750 / month** (7-year tenure) or **~₹1,350 / month** (10-year tenure)
  - Monthly TNEB Bill Savings: **~₹2,500 – ₹3,500 / month**

🏦 **Nationalized Bank Solar Loan Benefits**:
1. **Zero Collateral Required**: Fast approval with basic KYC and domestic electricity service card.
2. **Concessional Interest**: Special ~7% p.a. green solar rate from nationalized banks (SBI, Canara, Indian Bank, PNB).
3. **The System Pays for Itself**: Your monthly TNEB electricity bill savings exceed the monthly loan EMI!

Existing customers, please sign in via the portal to view your active EMI schedule. For new installations, contact us at 📞 **+91 80724 54996**.`;
    }
  }

  // 5. SPECIFIC CUSTOMER SOLAR CAPACITY / KW QUERY (Authorized session only)
  if (targetCustomer && /\b(kw|kwh|kilowatt|capacity|solar size|system size|how many kw|how much kw|solar capacity|பேனல் அளவு|திறன்|எத்தனை கிலோவாட்|எவ்வளவு kw)\b/i.test(query)) {
    const cap = Number(targetCustomer.solarCapacity) || 3;
    const dailyEst = (cap * 4.4).toFixed(1);
    const monthlyEst = Math.round(cap * 4.4 * 30);
    const annualEst = Math.round(cap * 4.4 * 365);
    const monthlySavings = Math.round(monthlyEst * 6.5);

    if (isTa) {
      return `**${targetCustomer.fullName}** (வாடிக்கையாளர் எண்: **${targetCustomer.customerId}**) அவர்களின் சோலார் கட்டமைப்பு **${cap} kW** திறன் கொண்டது.

⚡ **மின் உற்பத்தி விவரங்கள்:**
• **சோலார் திறன்**: ${cap} kW (${targetCustomer.solarBrand || 'Tier-1 Mono PERC'})
• **தினசரி உற்பத்தி**: ~${dailyEst} யூனிட்கள் (kWh)
• **மாதாந்திர உற்பத்தி**: ~${monthlyEst} யூனிட்கள்
• **வருடாந்திர உற்பத்தி**: ~${annualEst.toLocaleString('en-IN')} யூனிட்கள்
• **உத்தேச EB பில் சேமிப்பு**: ~₹${monthlySavings.toLocaleString('en-IN')} / மாதம்

💰 **கடன் & தவணை நிலை:**
• **சோலார் மொத்த செலவு**: ₹${Number(targetCustomer.solarCost || 0).toLocaleString('en-IN')}
• **முன்பணம்**: ₹${Number(targetCustomer.downPayment || 0).toLocaleString('en-IN')} | **கடன் தொகை**: ₹${Number(targetCustomer.loanAmount || 0).toLocaleString('en-IN')}
• **மாதாந்திர தவணை (EMI)**: ₹${Number(targetCustomer.monthlyEmi || 0).toLocaleString('en-IN')} / மாதம்
• **கடன் நிலை**: ${targetCustomer.loanStatus === 'Active' ? 'செயலில் உள்ளது (Active)' : targetCustomer.loanStatus}`;
    }

    return `**${targetCustomer.fullName}** (Customer ID: **${targetCustomer.customerId}**) has a **${cap} kW** Rooftop Solar System.

⚡ **System & Generation Details:**
• **Solar Capacity**: ${cap} kW (${targetCustomer.solarBrand || 'Tier-1 Mono PERC Modules'})
• **Average Daily Output**: ~${dailyEst} Units (kWh) / day
• **Estimated Monthly Generation**: ~${monthlyEst} Units (kWh) / month
• **Annual Output**: ~${annualEst.toLocaleString('en-IN')} Units / year
• **Estimated TNEB Bill Savings**: ~₹${monthlySavings.toLocaleString('en-IN')} / month

💰 **Financing & Loan Status:**
• **Total Solar System Cost**: ₹${Number(targetCustomer.solarCost || 0).toLocaleString('en-IN')}
• **Down Payment**: ₹${Number(targetCustomer.downPayment || 0).toLocaleString('en-IN')} | **Loan Principal**: ₹${Number(targetCustomer.loanAmount || 0).toLocaleString('en-IN')}
• **Monthly EMI**: ₹${Number(targetCustomer.monthlyEmi || 0).toLocaleString('en-IN')} / month
• **Loan Status**: ${targetCustomer.loanStatus || 'Active'} (${targetCustomer.paymentStatus || 'Pending'})`;
  }

  // 6. SPECIFIC CUSTOMER EMI, LOAN & DUE DATE QUERY (Authorized session only)
  if (targetCustomer && /(emi|due|payment|installment|loan|balance|outstanding|late fee|penalty|loan status|தவணை|கடன்|நிலுவை|கடைசி தேதி)/i.test(query) && !/(subsidy|pm surya|surya ghar|surya|மானியம்)/i.test(query)) {
    const schedule = Array.isArray(targetCustomer.emiSchedule) ? targetCustomer.emiSchedule : [];
    const nextPending = schedule.find(e => e.status !== 'Paid');

    if (!nextPending) {
      return isTa
        ? `வாழ்த்துகள்! **${targetCustomer.fullName}** (ID: ${targetCustomer.customerId}) அவர்களின் அனைத்து சோலார் கடன் தவணைகளும் முழுமையாக செலுத்தப்பட்டுவிட்டன. கணக்கில் எந்த நிலுவைத் தொகையும் இல்லை.`
        : `Great news! All installments for **${targetCustomer.fullName}** (ID: ${targetCustomer.customerId}) are fully paid off. Total outstanding balance is ₹0.`;
    }

    if (isTa) {
      return `**${targetCustomer.fullName}** (வாடிக்கையாளர் எண்: **${targetCustomer.customerId}**) தவணை விவரங்கள்:

📋 **தவணை எண்**: #${nextPending.emiNumber}
💵 **தவணை தொகை (EMI)**: ₹${Number(nextPending.emiAmount).toLocaleString('en-IN')}
📅 **செலுத்த வேண்டிய கடைசி தேதி**: ${nextPending.dueDate || 'அடுத்த தவணை'}
⚠️ **தாமதக் கட்டணம்**: ₹${nextPending.lateFee || 0}
🏦 **மொத்த கடன் நிலுவை**: ₹${Number(targetCustomer.totalOutstandingAmount || nextPending.emiAmount).toLocaleString('en-IN')}
📱 **தொடர்பு எண்**: ${targetCustomer.mobileNumber || 'N/A'}`;
    }

    return `EMI & Loan installment details for **${targetCustomer.fullName}** (Customer ID: **${targetCustomer.customerId}**):

📋 **Upcoming Installment**: #${nextPending.emiNumber}
💵 **EMI Due Amount**: ₹${Number(nextPending.emiAmount).toLocaleString('en-IN')}
📅 **Due Date**: ${nextPending.dueDate || 'Upcoming Monthly Due'}
⚠️ **Late Fee Penalty**: ₹${nextPending.lateFee || 0}
🏦 **Total Remaining Loan Balance**: ₹${Number(targetCustomer.totalOutstandingAmount || nextPending.emiAmount).toLocaleString('en-IN')}
📱 **Registered Mobile**: ${targetCustomer.mobileNumber || 'N/A'}`;
  }

  // 7. SPECIFIC CUSTOMER PROFILE / DETAILS / CONTACT QUERY (Authorized session only)
  if (targetCustomer && (
    /(detail|details|info|information|profile|who is|tell me about|contact|address|phone|mobile|tneb|விவரம்|யார்|முகவரி)/i.test(query) ||
    new RegExp(`\\b${targetCustomer.fullName}\\b`, 'i').test(query)
  )) {
    if (isTa) {
      return `**${targetCustomer.fullName}** வாடிக்கையாளர் விவரங்கள்:

• **வாடிக்கையாளர் எண்**: ${targetCustomer.customerId}
• **தொடர்பு எண்**: ${targetCustomer.mobileNumber || 'N/A'} (மாற்று: ${targetCustomer.alternateNumber || 'N/A'})
• **முகவரி**: ${targetCustomer.address || ''}, ${targetCustomer.city || ''}, ${targetCustomer.district || 'Thiruvallur'} – ${targetCustomer.pinCode || '602001'}
• **TNEB நுகர்வோர் எண்**: ${targetCustomer.tnebConsumerNumber || 'N/A'}
• **சோலார் கட்டமைப்பு**: **${targetCustomer.solarCapacity || 3} kW** (${targetCustomer.solarBrand || 'MRS Solar'})
• **கடன் தொகை**: ₹${Number(targetCustomer.loanAmount || 0).toLocaleString('en-IN')} (மாதாந்திர தவணை: ₹${Number(targetCustomer.monthlyEmi || 0).toLocaleString('en-IN')})
• **கடன் நிலை**: ${targetCustomer.loanStatus || 'Active'}`;
    }

    return `Customer Profile for **${targetCustomer.fullName}**:

• **Customer ID**: ${targetCustomer.customerId}
• **Mobile Number**: ${targetCustomer.mobileNumber || 'N/A'} (Alternate: ${targetCustomer.alternateNumber || 'N/A'})
• **Installation Address**: ${targetCustomer.address || ''}, ${targetCustomer.city || ''}, ${targetCustomer.district || 'Thiruvallur'} – ${targetCustomer.pinCode || '602001'}
• **TNEB Consumer No**: ${targetCustomer.tnebConsumerNumber || 'N/A'}
• **Solar System Capacity**: **${targetCustomer.solarCapacity || 3} kW** (${targetCustomer.solarBrand || 'MRS Solar'})
• **Financing**: Total ₹${Number(targetCustomer.solarCost || 0).toLocaleString('en-IN')} | Loan ₹${Number(targetCustomer.loanAmount || 0).toLocaleString('en-IN')} | Monthly EMI ₹${Number(targetCustomer.monthlyEmi || 0).toLocaleString('en-IN')}
• **Loan Status**: ${targetCustomer.loanStatus || 'Active'} (${targetCustomer.paymentStatus || 'Pending'})`;
  }

  // 8. DIRECTORY / LIST ALL CUSTOMERS QUERY (Strictly RBAC Restricted)
  if (/(all customer|list customer|how many customer|show customer|customers list|வாடிக்கையாளர் பட்டியல்|எத்தனை வாடிக்கையாளர்கள்|வாடிக்கையாளர்கள்)/i.test(query)) {
    if (userRole === 'admin' || userRole === 'manager') {
      const list = Array.isArray(allCustomers) && allCustomers.length > 0 ? allCustomers : [];
      if (list.length > 0) {
        if (isTa) {
          return `MRS SOLAR பதிவு செய்யப்பட்ட **${list.length} வாடிக்கையாளர்கள்**:

${list.slice(0, 25).map((c, i) => `${i + 1}. **${c.fullName}** (எண்: **${c.customerId}**)
   • சோலார் திறன்: **${c.solarCapacity || 3} kW**
   • கடன் தொகை: ₹${Number(c.loanAmount || 0).toLocaleString('en-IN')} | EMI: ₹${Number(c.monthlyEmi || 0).toLocaleString('en-IN')}/மாதம்
   • தொலைபேசி: ${c.mobileNumber || 'N/A'} | நிலை: ${c.loanStatus || 'Active'}`).join('\n\n')}`;
        }

        return `MRS SOLAR currently manages **${list.length} registered customer accounts**:

${list.slice(0, 25).map((c, i) => `${i + 1}. **${c.fullName}** (ID: **${c.customerId}**)
   • **Solar Capacity**: **${c.solarCapacity || 3} kW** (${c.solarBrand || 'MRS Solar'})
   • **Loan Amount**: ₹${Number(c.loanAmount || 0).toLocaleString('en-IN')} | **EMI**: ₹${Number(c.monthlyEmi || 0).toLocaleString('en-IN')} / month
   • **Phone**: ${c.mobileNumber || 'N/A'} | **Status**: ${c.loanStatus || 'Active'} (${c.paymentStatus || 'Pending'})`).join('\n\n')}`;
      }
    } else if (userRole === 'customer') {
      return isTa
        ? `🔒 தரவு பாதுகாப்பு விதிமுறைகளின்படி, உங்கள் சொந்த சோலார் கணக்கு (${customer?.fullName || ''}) விவரங்களை மட்டுமே பார்க்க முடியும்.`
        : `🔒 For privacy and data security, I can only provide details for your personal registered solar account (${customer?.fullName || 'your account'}).`;
    } else {
      return isTa
        ? `🔒 வாடிக்கையாளர் தரவு பாதுகாப்பு மற்றும் ரகசியத்தன்மை காரணமாக தனிநபர் கணக்கு விவரங்கள் பாதுகாக்கப்பட்டுள்ளன. தயவுசெய்து உங்கள் கணக்கில் உள்நுழையவும்.`
        : `🔒 For privacy and data security, individual customer accounts and financing records are confidential. Please sign in to your MRS SOLAR customer or staff account.`;
    }
  }

  // 9. UNKNOWN CUSTOMER LOOKUP (Strictly RBAC Restricted - Zero data leakage)
  const unknownNameMatch = query.match(/(?:who is|profile of|account of|details for|status for)\s+([a-zA-Z\u0B80-\u0BFF]{3,15})/i);
  if (unknownNameMatch && !targetCustomer) {
    const attemptedName = unknownNameMatch[1];
    if (userRole === 'admin') {
      return isTa
        ? `மன்னிக்கவும், எங்கள் தரவுத்தளத்தில் **"${attemptedName}"** என்ற பெயரில் வாடிக்கையாளர் பதிவு எதுவும் கிடைக்கவில்லை. தயவுசெய்து எழுத்துப்பிழையை சரிபார்க்கவும் அல்லது நிர்வாக டாஷ்போர்டில் உள்ள வாடிக்கையாளர் பட்டியலை பார்க்கவும்.`
        : `I searched our records, but could not find an account matching **"${attemptedName}"**. Please verify the spelling or check the Customer Directory in your Owner Portal.`;
    }
    if (userRole === 'customer') {
      return isTa
        ? `🔒 பாதுகாப்பு காரணங்களுக்காக, உங்கள் சொந்த சோலார் கணக்கு (${customer?.fullName || ''}) விவரங்களை மட்டுமே அறிய முடியும்.`
        : `🔒 For privacy and data protection, I can only provide information regarding your personal registered solar account (${customer?.fullName || 'your account'}).`;
    }
    return isTa
      ? `🔒 வாடிக்கையாளர் தரவு பாதுகாப்பு மற்றும் ரகசியத்தன்மை காரணமாக தனிநபர் கணக்கு விவரங்கள் பாதுகாக்கப்பட்டுள்ளன. உங்கள் தனிப்பட்ட கணக்கை அணுக தயவுசெய்து உள்நுழையவும்.`
      : `🔒 For privacy and data security, individual customer accounts, solar installations, and loan details are confidential. Please sign in to your MRS SOLAR customer or staff account to access personal records.`;
  }

  // 9. DYNAMIC ARBITRARY KW SOLAR GENERATION CALCULATOR
  // Matches "how many units for 5kw", "5 kw generation", "10 kw output", etc.
  const kwMatch = query.match(/(\d+(?:\.\d+)?)\s*(?:kw|kwh|kilo\s*watt)/i);
  if (kwMatch) {
    const specifiedKw = parseFloat(kwMatch[1]);
    if (specifiedKw > 0 && specifiedKw <= 1000) {
      const dailyUnits = +(specifiedKw * 4.4).toFixed(1);
      const monthlyUnits = Math.round(specifiedKw * 4.4 * 30);
      const annualUnits = Math.round(specifiedKw * 4.4 * 365);
      const monthlySavings = Math.round(monthlyUnits * 6.5);

      if (isTa) {
        return `**${specifiedKw} kW** கூரை சோலார் அமைப்பின் மின் உற்பத்தி கணக்கீடு (தமிழ்நாடு 4.4 மணிநேர சூரிய வெளிச்சம்):

⚡ **தினசரி மின் உற்பத்தி**: ~**${dailyUnits} யூனிட்கள்** (kWh)
📅 **மாதாந்திர மின் உற்பத்தி**: ~**${monthlyUnits.toLocaleString('en-IN')} யூனிட்கள்**
☀️ **வருடாந்திர உற்பத்தி**: ~**${annualUnits.toLocaleString('en-IN')} யூனிட்கள்**
💰 **உத்தேச TNEB பில் சேமிப்பு**: ~**₹${monthlySavings.toLocaleString('en-IN')} / மாதம்**

(TANGEDCO நெட்-மீட்டர் மூலம் இந்த யூனிட்கள் உங்கள் இருமாத பில்லில் கழிக்கப்படும்).`;
      }

      return `Calculated generation for a **${specifiedKw} kW** Rooftop Solar System (Tamil Nadu benchmark: 4.4 Peak Sun Hours):

⚡ **Average Daily Output**: ~**${dailyUnits} Units** (kWh) / day
📅 **Monthly Generation**: ~**${monthlyUnits.toLocaleString('en-IN')} Units** (kWh) / month
☀️ **Annual Generation**: ~**${annualUnits.toLocaleString('en-IN')} Units** / year
💰 **Estimated TNEB Bill Savings**: ~**₹${monthlySavings.toLocaleString('en-IN')} / month**

*(Formula: Capacity ${specifiedKw} kW × 4.4 = Daily Units. Under TANGEDCO Net Metering, surplus units directly offset your consumption slab).*`;
    }
  }

  // 10. SOLAR GENERATION & BENCHMARKS (General)
  if (
    /(generat|electric|power|solar.*units?|rooftop.*power|output|produce|production|yield|how much.*(solar|electr|unit|power)|கரண்ட்|மின்சாரம்|உற்பத்தி|யூனிட்|தயாரிக்கும்)/i.test(query) &&
    !/(cost|price|quotation|subsidy|emi|due|clean|wash|dust|service|maintenance|warranty|contact|phone|help|number|battery|batteries|backup|cut|outage|ups|off-grid|hybrid|load shedding|பேட்டரி|மின்வெட்டு)/i.test(query)
  ) {
    if (isTa) {
      return `தமிழ்நாட்டின் சராசரி 4.4 மணிநேர சூரிய வெளிச்சத்தில் சோலார் உற்பத்தி விவரங்கள்:

• **1 kW அமைப்பு**: தினசரி ~4.4 யூனிட்கள் | மாதம் ~130 யூனிட்கள் | சேமிப்பு ~₹800/மாதம்
• **2 kW அமைப்பு**: தினசரி ~8.8 யூனிட்கள் | மாதம் ~265 யூனிட்கள் | சேமிப்பு ~₹1,700/மாதம்
• **3 kW அமைப்பு (வீடுகளுக்கு சிறந்தது)**: தினசரி ~13.2 யூனிட்கள் | மாதம் ~395 யூனிட்கள் | சேமிப்பு ~₹2,500 - ₹3,000/மாதம்
• **5 kW அமைப்பு**: தினசரி ~22.0 யூனிட்கள் | மாதம் ~660 யூனிட்கள் | சேமிப்பு ~₹4,500 - ₹5,500/மாதம்
• **10 kW அமைப்பு**: தினசரி ~44.0 யூனிட்கள் | மாதம் ~1,320 யூனிட்கள் | சேமிப்பு ~₹9,000 - ₹11,000/மாதம்

⚡ **கணக்கீட்டு சூத்திரம்**: \`சோலார் திறன் (kW) × 4.4 = தினசரி யூனிட்கள்\`.`;
    }

    return `Standard Rooftop Solar generation benchmarks across Tamil Nadu (based on 4.4 Peak Sun Hours/day):

• **1 kW System**: ~4.4 Units/day | ~130 Units/month | Saves ~₹800/month
• **2 kW System**: ~8.8 Units/day | ~265 Units/month | Saves ~₹1,700/month
• **3 kW System (Most Popular for Homes)**: ~13.2 Units/day | ~395 Units/month | Saves ~₹2,500 – ₹3,000/month
• **5 kW System (Large Homes & Offices)**: ~22.0 Units/day | ~660 Units/month | Saves ~₹4,500 – ₹5,500/month
• **10 kW Commercial System**: ~44.0 Units/day | ~1,320 Units/month | Saves ~₹9,000 – ₹11,000/month

⚡ **Quick Formula**: \`System Capacity (kW) × 4.4 = Expected Daily Generation (Units)\`. Under TANGEDCO Net Metering, surplus units roll over to subsequent bi-monthly bills!`;
  }

  // 11. CENTRAL GOVERNMENT PM SURYA GHAR SUBSIDY (₹78,000)
  if (/(subsidy|pm surya|surya ghar|surya|muft bijli|central government|central subsidy|78000|30000|60000|dbt|national portal|government scheme|solar scheme|மானியம்|சூர்யா கர்|மத்திய அரசு|முஃப்ட் பிஜ்லி|மத்திய மானியம்|திட்டம்)/i.test(query)) {
    if (targetCustomer) {
      const sub = targetCustomer.subsidyDetails || getDefaultSubsidyDetails(targetCustomer);
      const stageObj = sub.stages?.find(s => s.id === sub.currentStage) || sub.stages?.[sub.currentStage - 1] || {};
      const stageName = isTa ? (stageObj.titleTa || `நிலை #${sub.currentStage}`) : (stageObj.titleEn || `Stage #${sub.currentStage}`);
      const bankInfo = targetCustomer.bankDetails?.bankName ? ` (${targetCustomer.bankDetails.bankName})` : '';

      if (isTa) {
        return `**${targetCustomer.fullName}** (வாடிக்கையாளர் எண்: **${targetCustomer.customerId}**) அவர்களின் **PM சூர்யா கர் முஃப்ட் பிஜ்லி யோஜனா** மானிய நிலை:

🏷️ **விண்ணப்ப எண்**: \`${sub.applicationNumber || 'PMSGY-TN-2026'}\`
💰 **உரித்தான மத்திய மானியத் தொகை**: **₹${Number(sub.eligibleAmount || 30000).toLocaleString('en-IN')}**
📍 **தற்போதைய நிலை (Stage ${sub.currentStage}/5)**: **${stageName}**
${stageObj.descTa ? `ℹ️ *${stageObj.descTa}*\n` : ''}
🏦 **வரவு பெறும் வங்கி**: ${targetCustomer.bankDetails?.accountNumber ? `A/c ...${targetCustomer.bankDetails.accountNumber.slice(-4)}${bankInfo}` : 'ஆதார் இணைக்கப்பட்ட வங்கிக் கணக்கு (DBT)'}
🌐 **தேசிய போர்ட்டல்**: pmsuryaghar.gov.in மூலம் நேரடி நிலையை கண்காணிக்கலாம்.

ஏதேனும் உதவி தேவைப்பட்டால் MRS SOLAR உதவி மையத்தை அழைக்கவும்: 📞 +91 80724 54996`;
      }

      return `**${targetCustomer.fullName}** (Customer ID: **${targetCustomer.customerId}**) **PM Surya Ghar: Muft Bijli Yojana** Subsidy Status:

🏷️ **Application Ref**: \`${sub.applicationNumber || 'PMSGY-TN-2026'}\`
💰 **Eligible Central Subsidy**: **₹${Number(sub.eligibleAmount || 30000).toLocaleString('en-IN')}**
📍 **Current Milestone (Stage ${sub.currentStage}/5)**: **${stageName}**
${stageObj.descEn ? `ℹ️ *${stageObj.descEn}*\n` : ''}
🏦 **Disbursement Channel**: Direct Benefit Transfer (DBT) to ${targetCustomer.bankDetails?.accountNumber ? `bank account ending in ...${targetCustomer.bankDetails.accountNumber.slice(-4)}${bankInfo}` : 'your Aadhaar-linked bank account'}.
🌐 **National Portal**: Track directly on pmsuryaghar.gov.in.

For any expedited liaisoning, contact MRS SOLAR support: 📞 +91 80724 54996`;
    }

    if (isTa) {
      return `மத்திய அரசின் **PM சூர்யா கர்: முஃப்ட் பிஜ்லி யோஜனா** நேரடி சோலார் மானிய விவரங்கள்:

• **1 kW அமைப்புக்கு**: **₹30,000** நேரடி மத்திய மானியம்
• **2 kW அமைப்புக்கு**: **₹60,000** நேரடி மத்திய மானியம்
• **3 kW அல்லது அதற்கு மேல்**: அதிகபட்சமாக **₹78,000** நேரடி மத்திய மானியம்

📌 **மானியம் பெறும் வழிமுறை**:
1. சொந்த கூரை மற்றும் உள்நாட்டு TANGEDCO LT-1A மின் இணைப்பு இருக்க வேண்டும்.
2. அங்கீகரிக்கப்பட்ட வெண்டரான MRS SOLAR மூலம் அமைப்பை நிறுவிய பின், மின்வாரியம் நெட்-மீட்டர் பொருத்தி ஆய்வு செய்யும்.
3. ஆய்வு முடிந்த 30 நாட்களுக்குள் மானியத் தொகை வாடிக்கையாளரின் வங்கிக் கணக்கில் DBT முறையில் நேரடியாக வரவு வைக்கப்படும்.`;
    }

    return `Central Government **PM Surya Ghar: Muft Bijli Yojana** Rooftop Solar Subsidy Guidelines:

• **1 kW Capacity**: **₹30,000** Direct Subsidy
• **2 kW Capacity**: **₹60,000** Direct Subsidy
• **3 kW & Above**: Maximum Direct Subsidy of **₹78,000**

📌 **How to Avail**:
1. **Eligibility**: Residential individual household with an active TANGEDCO LT-1A domestic connection.
2. **Installation**: Completed with MNRE-approved DCR solar modules by MRS SOLAR.
3. **Disbursement**: Following TNEB bidirectional net-meter inspection and grid synchronization, the subsidy is credited directly to your bank account via DBT.`;
  }

  // 12. TNEB / TANGEDCO NET-METERING & BILL SAVINGS
  if (/(tangedco|tneb|net meter|metering|bi-monthly|tariff|slab|lt-1a|100 free|100 unit|eb bill|electricity bill|bill saving|surplus|grid export|grid import|import.*export|bill tally|tally|மின்வாரியம்|டான்ஜெட்கோ|நெட் மீட்டர்|கரண்ட் பில்|ஈபி பில்|இலவச மின்சாரம்|100 யூனிட்|சேமிப்பு|பில் கணக்கீடு)/i.test(query)) {
    if (isTa) {
      return `தமிழ்நாடு மின்சார ஒழுங்குமுறை ஆணையத்தின் (TNERC LT-1A) ஆன்-கிரிட் சோலார் நெட்-மீட்டர் பில் கணக்கீடு முறை:

1. **இருவழி மீட்டர் அளவீடு (Bi-Directional Readings)**:
   • **Grid Import**: இரவு மற்றும் மேகமூட்ட நேரங்களில் TNEB கிரிட்டில் இருந்து நீங்கள் பயன்படுத்திய அலகுகள்.
   • **Grid Export**: பகலில் உங்கள் வீட்டு உபயோகம் போக TNEB-க்கு ஏற்றுமதி செய்யப்பட்ட உபரி சோலார் அலகுகள்.
2. **நிகர கணக்கீட்டு அலகுகள் (Net Units)**:
   • \`நிகர அலகுகள் = கிரிட் பயன்பாடு (Import) - சோலார் ஏற்றுமதி (Export)\`.
3. **முதல் 100 யூனிட்கள் 100% இலவசம்**: தமிழக அரசு வழங்கும் 100 இலவச யூனிட்கள் இந்த நிகர அலகுகளுக்கு பொருந்தும். நிகர அலகுகள் 100-க்குள் இருந்தால் பில் **₹0.00**!
4. **உபரி சேமிப்பு (Banked Energy Credit)**: சோலார் ஏற்றுமதி பயன்பாட்டை விட அதிகமாக இருந்தால் (\`Export > Import\`), உபரி அலகுகள் அடுத்த இருமாத பில்லுக்கு வரவு வைக்கப்படும்.
5. **விலை உயர்ந்த ஸ்லாப்கள் ரத்து**: TNEB-ன் அதிகபட்ச கட்டண ஸ்லாப்கள் (₹6 - ₹11/யூனிட்) சோலார் மூலம் முதலில் கழிக்கப்படுவதால் 85% முதல் 100% வரை மின் கட்டணம் மிச்சமாகும்!`;
    }

    return `TANGEDCO / TNERC Tariff LT-1A Domestic Net-Metering & Bill Tallying Architecture:

1. **Bi-Directional Meter Registers**:
   • **Grid Import (kWh)**: Units drawn from the TNEB grid at night or during high household load.
   • **Grid Export (kWh)**: Surplus solar units pushed into the TNEB grid after instant daytime home self-use.
2. **Net Billed Units Equation**:
   • \`Net Billed Units = max(0, Grid Import - Grid Export - Banked Credit)\`.
3. **100 Free Units Subsidy**: Tamil Nadu's 100 Free Units domestic subsidy applies directly to your Net Billed Units. If Net Units ≤ 100, your energy charges are **₹0.00 (100% FREE)**!
4. **Banked Surplus Energy Rollover**: If solar export exceeds grid import, surplus units are banked as energy credits and carried forward to offset future billing cycles.
5. **High Slab Elimination**: High TNEB telescopic tiers (up to ₹11.00/unit) are eliminated first, yielding typical bi-monthly bill reductions of 90% to 100%!`;
  }

  // 12b. BATTERY-FREE ON-GRID SYSTEM ARCHITECTURE & POWER CUT / BACKUP QUERIES
  if (/(battery|batteries|backup|power cut|current cut|current poiruchu|ups|off grid|off-grid|hybrid|blackout|outage|load shedding|inverter battery|பேட்டரி|பேட்டரியா|மின்வெட்டு|கரண்ட் போனா|பேக் அப்)/i.test(query)) {
    if (isTa) {
      return `MRS SOLAR அமைப்பது **100% பேட்டரி இல்லாத ஆன்-கிரிட் (Battery-Free On-Grid) சோலார் கட்டமைப்பு** ஆகும்:

1. **பேட்டரிகள் முற்றிலும் தேவையில்லை**: 3-5 ஆண்டுகளுக்கு ஒருமுறை மாற்ற வேண்டிய விலை உயர்ந்த ரசாயன பேட்டரிகள் இதில் கிடையாது (₹80,000+ பராமரிப்பு செலவு மிச்சம்).
2. **நேரடி பயன்பாடு & நெட்-மீட்டர்**: பகலில் சோலார் மின்சாரம் உங்கள் வீட்டின் உபயோகத்திற்கு நேரடியாக பயன்படும்; மீதமுள்ள மின்சாரம் TNEB கிரிட்டுக்கு இருவழி நெட்-மீட்டர் மூலம் ஏற்றுமதி செய்யப்படும்.
3. **இரவு நேர பயன்பாடு**: இரவில் தேவையான மின்சாரம் வழக்கம்போல TNEB கிரிட் மூலமாக பெறப்படும்.
4. **மின்வெட்டு (Power Cut) போது என்ன நடக்கும்?**: மத்திய மின்சார ஆணையத்தின் (CEA / TNERC) பாதுகாப்பு விதிகளின்படி, TNEB மின்கம்பங்களில் வேலை செய்யும் ஊழியர்களின் பாதுகாப்புக்காக (**Anti-Islanding Safety**), மின்வெட்டின் போது ஆன்-கிரிட் இன்வெர்ட்டர் தானாகவே பாதுகாப்பாக நின்றுவிடும்.
5. **பில் மிச்சம்**: உங்கள் இருமாத பில்லில் கிரிட் இறக்குமதியில் இருந்து சோலார் ஏற்றுமதி கழிக்கப்பட்டு (Import - Export), 100 இலவச யூனிட்களும் பொருந்தி பில் ₹0 ஆக குறையும்!`;
    }

    return `MRS SOLAR installs **100% Battery-Free On-Grid (Grid-Tied) Rooftop Solar Systems**:

1. **Zero Battery Overhead**: No heavy chemical batteries to maintain, top up with acid, or replace every 3–5 years, saving you over ₹80,000+ in maintenance costs over the system lifetime.
2. **Daytime Self-Consumption**: Solar power generated by Tier-1 PV modules is converted directly by your on-grid string inverter (Growatt / Solis / Deye) and powers your household appliances in real-time.
3. **Bi-Directional Net-Meter Export**: All surplus power not consumed during the day flows directly into the TANGEDCO grid, spinning your net meter in reverse.
4. **Night Grid Import**: At night or during peak load demand, electricity is drawn seamlessly from the TNEB grid.
5. **Why Inverter Trips During Outages (Anti-Islanding)?**: As mandated by CEA and TNERC electrical safety standards, all grid-tied on-grid inverters must automatically shut down during a TNEB grid power failure to prevent back-feeding electricity into external power lines and protecting linesmen.
6. **TNEB Bill Tally**: You are billed only on Net Units (Grid Import minus Solar Export) with Tamil Nadu's 100 Free Units applied, driving your bi-monthly bill to near zero!`;
  }

  // 13. UPI, GPAY & PAYMENT ASSISTANCE
  if (/(upi|gpay|google pay|phonepe|paytm|qr code|qr|how to pay|payment method|pay installment|bank transfer|utr|receipt|செலுத்து|பணம் கட்ட|கூகிள் பே|போன்பே|ஸ்கேன்|க்யூஆர்|ரசீது|வங்கிக் குறிப்பு)/i.test(query)) {
    if (isTa) {
      return `Google Pay, PhonePe அல்லது Paytm மூலம் தவணை செலுத்தும் முறை:

• **முதன்மை UPI ID**: \`rsanthoshkumar376@oksbi\` (Mr Santhoshkumar R - SBI)
• **இரண்டாம் நிலை UPI ID**: \`mrssolar@okaxis\` (MRS SOLAR ENERGY - Axis Bank)

📌 **செலுத்தும் முறை**:
1. உங்கள் டாஷ்போர்டில் உள்ள **"தவணை செலுத்து (Pay Installment)"** பொத்தானை அழுத்தவும்.
2. உங்கள் தவணை தொகைக்கு உருவாக்கப்பட்ட UPI QR குறியீட்டை ஸ்கேன் செய்து பணம் செலுத்தவும்.
3. பணம் செலுத்திய பின் வங்கி வழங்கிய **12-இலக்க UTR எண்** உள்ளிடவும். உடனடியாக ஜிஎஸ்டி ரசீது கிடைக்கும்.`;
    }

    return `How to pay your monthly EMI via UPI / Google Pay:

• **Primary UPI ID**: \`rsanthoshkumar376@oksbi\` (Mr Santhoshkumar R – State Bank of India)
• **Secondary UPI ID**: \`mrssolar@okaxis\` (MRS SOLAR ENERGY – Axis Bank)

📌 **Quick Steps**:
1. Tap the **"Pay Installment"** button on your Customer Dashboard.
2. Scan the dynamic UPI QR code generated specifically for your pending installment using Google Pay, PhonePe, or Paytm.
3. Enter the **12-digit Bank UTR / Reference Number** after completing payment.
4. Your formal GST Tax Invoice & Receipt is generated and emailed immediately.`;
  }

  // 14. SOLAR SYSTEM COST, PRICING & ROI (PAYBACK)
  if (/(cost|price|pricing|quotation|quote|rate|expense|investment|payback|roi|expensive|worth|how much.*(cost|price|setup|system)|விலை|செலவு|மதிப்பு|கொட்டேஷன்|எவ்வளவு ஆகும்|முதலீடு)/i.test(query)) {
    if (isTa) {
      return `தமிழ்நாட்டில் சோலார் திட்ட மதிப்பீடு & செலவு விவரங்கள்:

• **1 kW கூரை சோலார்**: ~₹70,000 *(மத்திய மானியம் ₹30,000 கழித்த பின் நிகர செலவு: ~₹40,000)*
• **2 kW கூரை சோலார்**: ~₹1,35,000 *(மத்திய மானியம் ₹60,000 கழித்த பின் நிகர செலவு: ~₹75,000)*
• **3 kW கூரை சோலார் (பரிந்துரைக்கப்படுவது)**: ~₹1,95,000 *(மத்திய மானியம் ₹78,000 கழித்த பின் நிகர செலவு: ~₹1,17,000)*

💡 **முதலீட்டு மீட்புக் காலம் (Payback)**: 3 முதல் 4 ஆண்டுகளில் முதலீடு முழுமையாக திரும்பக் கிடைக்கும். அமைப்பின் ஆயுட்காலம் 25+ ஆண்டுகள் என்பதால் அடுத்த 20+ ஆண்டுகள் மின்சாரம் முற்றிலும் இலவசம்!`;
    }

    return `Standard Rooftop Solar System Pricing in Tamil Nadu (Turnkey EPC):

• **1 kW System**: ~₹70,000 *(Net cost after ₹30,000 subsidy: ~₹40,000)*
• **2 kW System**: ~₹1,35,000 *(Net cost after ₹60,000 subsidy: ~₹75,000)*
• **3 kW System (Recommended)**: ~₹1,95,000 *(Net cost after ₹78,000 subsidy: ~₹1,17,000)*

💡 **Return on Investment (ROI)**: Payback period is typically **3 to 4 years**. Since the Tier-1 solar panels are warrantied for **25 years**, you enjoy over 20 years of completely free electricity!`;
  }

  // 14b. ADMIN SOLAR ENGINEERING & TROUBLESHOOTING COPILOT (In Owner Portal)
  if (role === 'admin' && /(inverter.*(error|fault|troubleshoot|diagnos|red|trip|code|issue|fix)|zero.*(power|generation|output)|tneb.*(issue|bill|problem)|meter.*(not running|reverse)|பழுது|எர்ரர்|இன்வெர்ட்டர்)/i.test(query)) {
    if (isTa) {
      return `🛠️ **நிர்வாகி சோலார் பொறியியல் வழிகாட்டுதல் (Owner Diagnostic Copilot)**:

1. **இன்வெர்ட்டர் பழுது & எர்ரர் குறியீடுகள் (Fault Codes)**:
   • **E01 / E02 (கிரிட் மின்னழுத்தம்)**: TNEB லைன் வோல்டேஜ் 190V - 250V வரம்பிற்குள் உள்ளதா என சரிபார்க்கவும்.
   • **E03 (இன்சுலேஷன் / எர்த் ஃபால்ட்)**: DC கம்பிகளில் மின்கசிவு அல்லது எர்த்திங் எதிர்ப்பு < 5 Ohms உள்ளதா என மல்டிமீட்டர் கொண்டு சோதிக்கவும்.
   • **E04 / E05 (அதிக வெப்பம்)**: இன்வெர்ட்டர் ஹீட்-சிங்க் பகுதியில் காற்றோட்டம் இருப்பதை உறுதிசெய்யவும்.
   • **ரெட் லைட் (Red Light / Alarm)**: AC & DC ஐசோலேட்டர்களை 5 நிமிடங்கள் ஆஃப் செய்து மீண்டும் ஆன் செய்து ரீசெட் செய்யவும்.

2. **மின் உற்பத்தி பூஜ்ஜியம் (0 Units / Zero Generation)**:
   • DC சந்திப்பு பெட்டியில் (AJB) உள்ள DC பியூஸ் (Fuse) மற்றும் DC SPD நல்ல நிலையில் உள்ளதா என பார்க்கவும்.
   • PV ஸ்ட்ரிங் DC வோல்டேஜ் MPPT தொடக்க வரம்பில் (120V - 450V) உள்ளதா என அளவிடவும்.
   • TANGEDCO நெட்-மீட்டரில் Export (Code 02) பதிவு சரியாக ஓடுகிறதா என சரிபார்க்கவும்.

3. **வாடிக்கையாளர் ஆதரவு**: களப் பொறியாளரை தளத்திற்கு அனுப்பவும் அல்லது தொலைபேசி மூலம் வழிகாட்டவும்.`;
    }

    return `🛠️ **Owner Portal Engineering Diagnostic Copilot**:

1. **Inverter Breakdown & Fault Code Resolution**:
   • **Error E01 / E02 (Grid Voltage Error)**: Measure AC grid voltage at the inverter terminal; ensure it is between 195V – 253V AC.
   • **Error E03 (Isolation / Earth Fault)**: High humidity or cable damage. Check insulation resistance of DC strings to ground (> 1 MΩ required).
   • **Error E04 / E05 (Inverter Overtemperature)**: Check ambient ventilation and clear debris from the aluminum heat-sink.
   • **Solid Red Alarm Light**: Turn OFF AC breaker first, then DC isolator. Wait 5 minutes for capacitor discharge, then power ON DC first, followed by AC.

2. **Zero Solar Generation Troubleshooting**:
   • Check the DC Array Junction Box (AJB) for blown DC fuses or tripped DC surge protection devices (SPDs).
   • Measure string open-circuit voltage (Voc) to verify PV module health and string connectivity.
   • Check TANGEDCO bidirectional meter active registers (Register 01: Import kWh, Register 02: Export kWh).
   • Verify inverter Wi-Fi / GPRS telemetry status to confirm if generation is logging online.

3. **Customer Resolution**: All customer incidents are tracked in the Owner Portal Notifications with contact numbers for rapid dispatch.`;
  }

  // 15. PANEL CLEANING & MAINTENANCE
  if (/(clean|dust|wash|water|dirty|maintenance|service|servicing|heat|temperature|inverter.*(temp|hot)|low.*generation|repair|சுத்தம்|தூசி|கழுவ|சர்வீஸ்|பராமரிப்பு)/i.test(query)) {
    if (isTa) {
      return `சோலார் பராமரிப்பு மற்றும் சுத்தம் செய்யும் வழிகாட்டுதல்கள்:

1. **சுத்தம் செய்யும் நேரம்**: காலை 7 மணிக்கு முன் அல்லது மாலை 5:30 மணிக்கு பின் மட்டுமே பேனல்களை சுத்தம் செய்ய வேண்டும் (நண்பகலில் குளிர்ந்த நீர் ஊற்றினால் கண்ணாடி விரிசல் ஏற்படலாம்).
2. **சுத்தமான நீர்**: உப்பு நீர் அல்லது கடினமான சவர்க்காரங்களை பயன்படுத்த வேண்டாம்; மென்மையான துணி அல்லது வைப்பரைப் பயன்படுத்தவும்.
3. **இன்வெர்ட்டர் காற்று வசதி**: இன்வெர்ட்டர் வெப்பம் 55°C-க்கு கீழ் இருக்க வேண்டும். காற்றோட்டமான இடத்தில் பொருத்தப்பட வேண்டும்.
4. **AI சோதனை**: சோலார் டிராக்கரில் உள்ள **"AI Health Diagnostic"** பொத்தானை அழுத்தி செயல்திறன் அளவை நிகழ்நேரத்தில் அறியலாம்.`;
    }

    return `Rooftop Solar Maintenance & Cleaning Best Practices:

1. **Optimal Cleaning Schedule**: Wash panel glass every 10–15 days using clean soft water.
2. **Best Time**: Early in the morning (before 8:00 AM) or late evening to prevent thermal shock to hot glass. Avoid harsh detergents or abrasive brushes.
3. **Inverter Airflow**: Keep the inverter heat-sink clear of debris. Optimal operating temperature is below 55°C.
4. **Automated Diagnostics**: Use the **"AI Health Diagnostic"** button on the Solar Tracker card to detect dust losses or grid voltage dips instantly.`;
  }

  // 16. WARRANTY & EQUIPMENT QUALITY
  if (/(warranty|guarantee|lifespan|life|durability|mono perc|topcon|dcr|bifacial|tier-1|quality|ஆயுட்காலம்|வாரண்டி|உத்தரவாதம்|தரம்)/i.test(query)) {
    if (isTa) {
      return `MRS SOLAR உபகரண உத்தரவாத விவரங்கள்:

• **சோலார் பேனல்கள்**: 25 ஆண்டுகள் செயல்திறன் உத்தரவாதம் (Tier-1 Mono PERC / TOPCon DCR). 25 ஆண்டுகளுக்குப் பிறகும் 80%+ திறன் தரும்.
• **ஆன்-கிரிட் இன்வெர்ட்டர்**: 5 முதல் 10 ஆண்டுகள் முழுமையான மாற்று உத்தரவாதம்.
• **கட்டமைப்பு (Mounting Structure)**: துருப்பிடிக்காத ஹாட்-டிப் கால்வனைஸ்ட் இரும்பு (GI) - 30+ ஆண்டுகள் ஆயுள்.`;
    }

    return `MRS SOLAR Equipment & Warranty Standards:

• **PV Modules**: **25-Year Linear Performance Warranty** (Tier-1 Mono PERC / TOPCon DCR modules certified for PM Surya Ghar). Guaranteed 80%+ output at Year 25.
• **Grid-Tied Inverter**: 5 to 10 Year comprehensive replacement warranty with Wi-Fi telemetry.
• **Mounting Structure**: Heavy-duty Hot-Dip Galvanized Iron (GI) rated to withstand 150 km/h wind speeds with 30+ years rust-proofing.`;
  }

  // 17. CONTACT, OFFICE & SUPPORT
  if (/(contact|phone|mobile|call|number|support|help|customer care|office|address|location|thiruvallur|where is|தொடர்பு|போன்|எண்|அலுவலகம்|முகவரி|உதவி)/i.test(query)) {
    if (isTa) {
      return `MRS SOLAR வாடிக்கையாளர் உதவி மையம் & தலைமையகம்:

📞 **தொலைபேசி**: +91 80724 54996
📧 **மின்னஞ்சல்**: rsanthoshkumar376@gmail.com
📍 **அலுவலகம்**: 74, Gandhi Road, MGM Nagar, Thiruvallur, Tamil Nadu – 602001.
⏰ **பணி நேரம்**: திங்கள் முதல் சனி வரை, காலை 9:00 முதல் மாலை 7:00 மணி வரை.`;
    }

    return `MRS SOLAR Customer Support & Headquarters:

📞 **Helpline**: +91 80724 54996
📧 **Email**: rsanthoshkumar376@gmail.com
📍 **Head Office**: 74, Gandhi Road, MGM Nagar, Thiruvallur, Tamil Nadu – 602001.
⏰ **Operating Hours**: Monday to Saturday, 9:00 AM – 7:00 PM IST.`;
  }

  // 17b. CUSTOMER SERVICE TICKETS & COMPLAINTS QUERY
  if (/(ticket|tickets|complaint|complaints|service request|issue status|status of my complaint|புகார்|டிக்கெட்)/i.test(query)) {
    if (role === 'customer' || targetCustomer) {
      const tickets = Array.isArray(customerTickets) && customerTickets.length > 0 ? customerTickets : [];
      if (tickets.length > 0) {
        if (isTa) {
          return `உங்கள் **${tickets.length} சேவை டிக்கெட்டுகள் (Service Tickets)** விவரம்:

${tickets.map((t, idx) => `${idx + 1}. **${t.ticketNumber || `#TKT-${idx + 1}`}** (${t.category || 'பொதுவான சேவை'})
   • நிலை: **${t.status === 'Open' ? '🟢 திறக்கப்பட்டுள்ளது (Open)' : t.status === 'Resolved' ? '✅ தீர்க்கப்பட்டது (Resolved)' : t.status}**
   • முன்னுரிமை: **${t.priority || 'Normal'}**
   • பதிவு தேதி: ${t.createdAt ? new Date(t.createdAt).toLocaleDateString('en-IN') : 'சமீபத்தியது'}
   • பிரச்சனை: "${(t.description || '').slice(0, 80)}"`).join('\n\n')}

புதிய புகார் பதிவு செய்ய உங்கள் பிரச்சனையை இங்கே விளக்கலாம் அல்லது எங்கள் உதவி மையத்தை அழைக்கலாம்: 📞 **+91 80724 54996**.`;
        }

        return `Status of your **${tickets.length} Service Tickets**:

${tickets.map((t, idx) => `${idx + 1}. **${t.ticketNumber || `#TKT-${idx + 1}`}** (${t.category || 'General Support'})
   • **Status**: ${t.status === 'Open' ? '🟢 Open (Assigned)' : t.status === 'Resolved' ? '✅ Resolved' : t.status}
   • **Priority**: ${t.priority || 'Normal'}
   • **Date Logged**: ${t.createdAt ? new Date(t.createdAt).toLocaleDateString('en-IN') : 'Recent'}
   • **Summary**: "${(t.description || '').slice(0, 80)}"`).join('\n\n')}

To report a new problem, simply describe it in chat or contact customer support at 📞 **+91 80724 54996**.`;
      } else {
        return isTa
          ? `உங்களுக்கு தற்போது எந்த நிலுவை சேவை புகார்களும் (Open Tickets) இல்லை! உங்கள் சோலார் கட்டமைப்பு நல்ல முறையில் இயங்குகிறது. புதிய உதவி தேவைப்பட்டால் இங்கே தெரிவிக்கவும்.`
          : `You currently have no open complaints or service tickets! Your solar system is operating under normal benchmark conditions. If you ever face an issue, simply describe it here and an official ticket will be logged instantly.`;
      }
    } else if (role === 'admin') {
      const openTkts = (allTickets || []).filter(t => t.status === 'Open');
      if (isTa) {
        return `நிர்வாகி அறிக்கை: தற்போது **${openTkts.length} திறந்த சேவை டிக்கெட்டுகள் (Open Tickets)** உள்ளன:
${openTkts.length > 0 ? openTkts.map((t, idx) => `${idx + 1}. **${t.ticketNumber || `#TKT-${idx + 1}`}** - ${t.customerName} (${t.customerMobile}): ${(t.description || '').slice(0, 60)}`).join('\n') : 'அனைத்து வாடிக்கையாளர் டிக்கெட்டுகளும் தீர்க்கப்பட்டுவிட்டன.'}`;
      }
      return `Owner Portal Status: There are currently **${openTkts.length} open service tickets**:
${openTkts.length > 0 ? openTkts.map((t, idx) => `${idx + 1}. **${t.ticketNumber || `#TKT-${idx + 1}`}** - ${t.customerName} (${t.customerMobile}): ${(t.description || '').slice(0, 60)}`).join('\n') : 'All customer service requests are resolved.'}`;
    }
  }

  // 17c. INQUIRY ABOUT SPECIAL DISCOUNTS & OFFERS
  if (/(referral|refer a friend|refer.*earn|bonus|earn money|refer|off|discount|offer|பரிந்துரை|தள்ளுபடி)/i.test(query)) {
    if (isTa) {
      return `☀️ **MRS SOLAR சலுகைகள் & உதவி மையம்**:

எங்கள் நேரடி கூரை சோலார் நிறுவல் மற்றும் மத்திய அரசின் **PM சூர்யா கர் முஃப்ட் பிஜ்லி யோஜனா** மூலம் **₹78,000 வரை நேரடி மானியம்** பெறலாம். 

கூடுதல் திட்டங்கள் மற்றும் சிறப்பு சலுகைகளுக்கு எங்கள் அலுவலகத்தை நேரடியாக தொடர்பு கொள்ளவும்:
📞 **+91 80724 54996**`;
    }

    return `☀️ **MRS SOLAR Offers & Information**:

Get up to **₹78,000 Direct Central Subsidy** via the **PM Surya Ghar Muft Bijli Yojana** with 0-downpayment bank financing options.

For any custom project inquiries or partner programs, please contact our support desk directly at:
📞 **+91 80724 54996** | ✉️ **rsanthoshkumar376@gmail.com**`;
  }

  // 17d. TECHNICIAN & COMMISSIONING CHECKLIST
  if (/(checklist|commissioning|inspection checklist|installation check|சரிபார்ப்பு)/i.test(query)) {
    if (isTa) {
      return `📋 **MRS SOLAR கூரை சோலார் கமிஷனிங் சரிபார்ப்புப் பட்டியல் (MNRE / TANGEDCO)**:

1. **கட்டமைப்பு & எர்த்திங்**: GI ஸ்ட்ரக்சர் நட்டு-போல்ட் உறுதி மற்றும் பிரத்யேக எர்த்திங் எதிர்ப்பு < 5 Ohms.
2. **DC ஸ்ட்ரிங் சோதனை**: ஓபன்-சர்க்யூட் வோல்டேஜ் (Voc) மற்றும் பொலாரிட்டி சரிபார்த்தல்.
3. **இன்வெர்ட்டர் ஒத்திசைவு**: TNEB கிரிட் மின்னழுத்தம் (220-245V) உடன் ஆன்-கிரிட் சின்க்ரோனைசேஷன்.
4. **பாதுகாப்பு சாதனங்கள்**: AC/DC SPD சர்ஜ் ப்ரொடெக்டர் மற்றும் MCB ட்ரிப் சோதனை.
5. **நெட்-மீட்டர்**: TANGEDCO இருவழி நெட்-மீட்டரில் Export (Code 02) பதிவு சீராக இயங்குதல்.`;
    }

    return `📋 **MRS SOLAR 5-Point Rooftop Solar Commissioning Checklist**:

1. **Mounting & Earthing**: High-wind-rated GI fasteners tightened; dedicated copper-bonded chemical earthing resistance < 5.0 Ω.
2. **DC String Health**: String open-circuit voltage (Voc) and short-circuit current (Isc) within manufacturer MPPT specs.
3. **Inverter Grid Sync**: Smooth phase synchronization with TANGEDCO 230V AC grid; zero leakage current.
4. **Surge & Disconnect Protection**: Type-II AC & DC SPDs operational with quick-break isolator switches.
5. **Bidirectional Net Metering**: TANGEDCO Net Meter seal intact; Export register (Register 02) incrementing actively.`;
  }

  // 18. ADMIN PORTFOLIO & RECOVERY STATS
  if (role === 'admin' && adminStats) {
    if (/(collection|overdue|portfolio|par|stats|profit|capital|வசூல்|லாபம்|நிலுவை|போர்ட்ஃபோலியோ)/i.test(query)) {
      if (isTa) {
        return `நிகழ்நேர நிதி & கடன் நிலை அறிக்கை:

• **மொத்த வாடிக்கையாளர்கள்**: ${adminStats.totalCustomers || 0}
• **செயலில் உள்ள கடன்கள்**: ${adminStats.activeCustomers || 0}
• **வசூலிக்கப்பட்ட மூலதனம்**: ₹${Number(adminStats.totalAmountCollected || 0).toLocaleString('en-IN')}
• **நிலுவைத் தொகை**: ₹${Number(adminStats.totalOutstandingAmount || 0).toLocaleString('en-IN')}
• **தவணை கடந்த வாடிக்கையாளர்கள்**: ${adminStats.overdueCustomers || 0}
• **மொத்த லாபம் (வட்டி + அபராதம்)**: ₹${Number(adminStats.totalProfit || 0).toLocaleString('en-IN')}
• **வசூல் திறன் (Recovery Rate)**: ${adminStats.parMetrics?.collectionEfficiencyPct || '100'}%`;
      }

      return `Live Financial & Portfolio Summary:

• **Total Registered Customers**: ${adminStats.totalCustomers || 0}
• **Active Financing Accounts**: ${adminStats.activeCustomers || 0}
• **Total Capital Collected**: ₹${Number(adminStats.totalAmountCollected || 0).toLocaleString('en-IN')}
• **Net Outstanding Dues**: ₹${Number(adminStats.totalOutstandingAmount || 0).toLocaleString('en-IN')}
• **Overdue Accounts**: ${adminStats.overdueCustomers || 0}
• **Accumulated Profit (Interest + Fees)**: ₹${Number(adminStats.totalProfit || 0).toLocaleString('en-IN')}
• **Portfolio Collection Rate**: ${adminStats.parMetrics?.collectionEfficiencyPct || '100'}%`;
    }
  }

  // 19. ROLE-AWARE INTELLIGENT DIRECT CONVERSATIONAL RESPONSE
  // Provides direct, tailored guidance based on who is asking
  if (isTa) {
    if (userRole === 'customer' && targetCustomer) {
      return `நான் உங்கள் கேள்வியைக் கவனித்தேன்: "${query}".
      
உங்கள் கணக்கு விவரங்கள் (${targetCustomer.fullName}):
• **உங்கள் சோலார் திறன்**: ${targetCustomer.solarCapacity || 3} kW
• **மாதாந்திர தவணை (EMI)**: ₹${Number(targetCustomer.monthlyEmi || 0).toLocaleString('en-IN')}/மாதம்
• **அடுத்த தவணை தேதி**: ${targetCustomer.emiSchedule?.find(e => e.status !== 'Paid')?.dueDate || 'செலுத்தப்பட்டுவிட்டது'}
• **நேரடி உதவி**: மேலாளரிடம் நேரடியாக பேச கீழே உள்ள **"Connect to Manager"** பொத்தானை அழுத்தலாம்.`;
    }

    if (userRole === 'worker') {
      return `களப் பொறியியல் வழிகாட்டுதல்:
• **கமிஷனிங்**: 5-புள்ளி நெட்-மீட்டர் சரிபார்ப்பு பட்டியல் பற்றி கேட்கலாம்.
• **எர்த்திங்**: ரசாயன எர்த்திங் எதிர்ப்பு சோதனை (< 5Ω).
• **இன்வெர்ட்டர்**: E01 முதல் E04 வரையிலான பழுது குறியீடுகள்.
• **பாதுகாப்பு**: கூரை வேலைகளில் பாதுகாப்பு பெல்ட் மற்றும் DC Voc சோதனை அவசியம்.`;
    }

    if (userRole === 'manager') {
      return `செயல்பாட்டு வழிகாட்டுதல் (மேலாளர் போர்ட்டல்):
• **களப்பணிகள்**: பணியாளர் பணி ஒதுக்கீடு நிலவரம்.
• **புகார்கள்**: திறந்த வாடிக்கையாளர் சேவை டிக்கெட்டுகள்.
• **இருப்பு**: சோலார் பேனல்கள் மற்றும் இன்வெர்ட்டர் இருப்பு நிலை.`;
    }

    if (userRole === 'admin') {
      return `நிர்வாக அறிக்கை & பகுப்பாய்வு:
• **வசூல்**: மொத்த வசூலிக்கப்பட்ட மூலதனம் மற்றும் நிலுவைத் தொகை.
• **வாடிக்கையாளர்கள்**: பதிவு செய்யப்பட்ட வாடிக்கையாளர் கணக்குகள் ஆய்வு.
• **செயல்பாடு**: நிறுவன லாபம் மற்றும் தணிக்கை பதிவுகள்.`;
    }

    // Public / Visitor (No login)
    return `MRS SOLAR பொது வழிகாட்டுதல்:
• **சோலார் மின் சேமிப்பு**: 3 kW கூரை சோலார் தினசரி ~13.2 யூனிட்கள் உற்பத்தி செய்து மாதம் ~₹2,500–₹3,000 மின் கட்டணத்தை மிச்சப்படுத்துகிறது.
• **மத்திய அரசு மானியம்**: PM சூர்யா கர் திட்டத்தின் கீழ் அதிகபட்சமாக **₹78,000 நேரடி மானியம்** பெறலாம்.
• **குறைந்த EMI கடன்**: வங்கிகள் மூலம் ~₹1,000 முதல் ₹1,500/மாதம் தவணையில் சோலார் அமைக்கலாம் (அடமானம் இல்லை, ~7% வட்டி).
• **உள்நுழைவு**: ஏற்கனவே வாடிக்கையாளராக இருந்தால் உங்கள் நேரலை உற்பத்தி மற்றும் தவணை விவரங்களை அறிய உள்நுழையவும்.
• **உதவி மையம்**: எங்களை **+91 80724 54996** என்ற எண்ணில் அழைக்கலாம்.`;
  }

  // English Role-Aware Responses
  if (userRole === 'customer' && targetCustomer) {
    return `I have reviewed your query regarding: **"${query}"**.

Quick Summary for your Account (${targetCustomer.fullName}):
• **Solar System**: ${targetCustomer.solarCapacity || 3} kW (${targetCustomer.solarBrand || 'Tier-1 Mono PERC'})
• **Monthly EMI**: ₹${Number(targetCustomer.monthlyEmi || 0).toLocaleString('en-IN')} / month
• **Next Due Date**: ${targetCustomer.emiSchedule?.find(e => e.status !== 'Paid')?.dueDate || 'Fully Paid'}
• **Assistance**: You can describe any inverter issue here or tap **"Connect to Manager"** to chat live with our support team.`;
  }

  if (userRole === 'worker') {
    return `Field Engineering Quick Guide:
• **Net-Meter Commissioning**: Ask for the 5-point MNRE/TANGEDCO commissioning checklist.
• **Earthing Resistance**: Chemical earthing must measure < 5.0 Ohms.
• **Inverter Fault Codes**: Ask about error codes E01, E02, E03 (insulation), or E04 (overheat).
• **Field Safety**: 100% PPE required (insulated safety boots, helmet, safety harness for roof work).`;
  }

  if (userRole === 'manager') {
    return `Operations Manager Copilot:
• **Task Dispatch**: Check field technician work orders and site survey allocations.
• **Support Tickets**: Review open customer complaints and dispatch technicians.
• **Inventory Alerts**: Check panel, inverter, and chemical earthing stock levels.`;
  }

  if (userRole === 'admin') {
    return `Executive Portfolio Overview:
• **Collections**: Check capital collected, portfolio recovery rate, and overdue loans.
• **Accounts**: Search specific customer installations or loan schedules.
• **Operations**: Review technical escalations, customer ratings, and audit trails.`;
  }

  // Public / Visitor (No login)
  return `I have reviewed your query regarding: **"${query}"**.

Here is what you need to know about Rooftop Solar:
• **Solar Power & Savings**: In Tamil Nadu, each 1 kW produces ~4.4 units/day. A standard 3 kW home system produces ~13.2 units/day and saves ~₹2,500–₹3,000/month on electricity bills.
• **Central Government Subsidy**: Rooftop solar qualifies for up to **₹78,000** direct DBT subsidy under the PM Surya Ghar Muft Bijli Yojana.
• **Low-Cost Bank EMI**: Concessional ~7% bank loans from nationalized banks (SBI, Canara, Indian Bank) with monthly EMIs starting at ~₹1,000 to ₹1,500/month (zero collateral).
• **Account Access**: Existing customers and staff, please sign in via the login portal to view your personal account dashboard.
• **Contact Us**: For quotes and free site feasibility surveys, call our Thiruvallur office at **+91 80724 54996**.`;
}

/**
 * Intelligent Document & KYC Regex Heuristic Extraction
 * Used as fallback or enhancement when scanning images.
 */
export function extractKycFromText(rawText) {
  const text = rawText || '';
  const result = {
    fullName: '',
    fatherName: '',
    aadhaarNumber: '',
    panNumber: '',
    address: '',
    city: '',
    district: '',
    state: 'Tamil Nadu',
    pinCode: '',
    tnebConsumerNumber: '',
    mobileNumber: '',
    documentType: 'General'
  };

  // 1. Aadhaar Number (12 digits, often formatted as 4-4-4)
  const aadhaarMatch = text.match(/\b\d{4}\s\d{4}\s\d{4}\b/) || text.match(/\b\d{12}\b/);
  if (aadhaarMatch) {
    result.aadhaarNumber = aadhaarMatch[0].replace(/\s+/g, '');
    result.documentType = 'Aadhaar Card';
  }

  // 2. PAN Number (5 letters + 4 digits + 1 letter, e.g. ABCDE1234F)
  const panMatch = text.match(/\b[A-Z]{5}[0-9]{4}[A-Z]{1}\b/);
  if (panMatch) {
    result.panNumber = panMatch[0];
    result.documentType = 'PAN Card';
  }

  // 3. Indian PIN Code (6 digits starting with 6 for Tamil Nadu / South India)
  const pinMatch = text.match(/\b6[0-9]{5}\b/);
  if (pinMatch) {
    result.pinCode = pinMatch[0];
  }

  // 4. Mobile Number (10 digits starting with 6, 7, 8, or 9)
  const mobileMatch = text.match(/\b[6-9]\d{9}\b/);
  if (mobileMatch) {
    result.mobileNumber = mobileMatch[0];
  }

  // 5. TNEB Consumer Number (9 to 12 digits, often with hyphen or region code 01-09)
  const tnebMatch = text.match(/(?:consumer|service|sc|eb|tneb|tangedco)\s*(?:no|num|number)?\s*[:.-]?\s*([0-9]{9,12})/i) ||
                    text.match(/\b0[1-9][0-9]{7,10}\b/);
  if (tnebMatch) {
    result.tnebConsumerNumber = tnebMatch[1] || tnebMatch[0];
    result.documentType = 'TNEB Electricity Bill';
  }

  return result;
}
