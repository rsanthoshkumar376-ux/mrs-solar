import puppeteer from 'puppeteer';

async function test() {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });

  // Monitor console errors
  page.on('console', msg => {
    if (msg.type() === 'error') console.log('BROWSER ERROR:', msg.text());
  });
  page.on('pageerror', err => {
    console.log('PAGE ERROR:', err.message);
  });

  console.log('Navigating to login...');
  await page.goto('https://mrs-solar-yj6e.vercel.app/login', { waitUntil: 'networkidle2' });

  // Fill in manager credentials
  await page.type('input[type="text"], input[name="username"], input[placeholder*="ID"], input[placeholder*="Username"]', 'MGR-1001');
  await page.type('input[type="password"]', 'Manager@123');
  
  await Promise.all([
    page.click('button[type="submit"]'),
    page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 10000 }).catch(() => {})
  ]);

  console.log('Current URL after login attempt:', page.url());

  // Wait 3 seconds
  await new Promise(r => setTimeout(r, 3000));

  // Extract all sidebar links text
  const sidebarLinks = await page.evaluate(() => {
    const nav = document.querySelector('nav');
    if (!nav) return [];
    return Array.from(nav.querySelectorAll('a')).map(a => a.innerText.trim());
  });

  console.log('Sidebar navigation items:');
  sidebarLinks.forEach((item, idx) => console.log(` ${idx + 1}. ${item}`));

  // Take screenshot
  await page.screenshot({ path: 'scripts/manager_sidebar_deduped.png' });
  console.log('Screenshot saved to scripts/manager_sidebar_deduped.png');

  await browser.close();
}

test().catch(console.error);
