import https from 'https';

function fetchPage(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ statusCode: res.statusCode, data }));
    }).on('error', reject);
  });
}

async function verify() {
  console.log('Fetching live index.html...');
  const res = await fetchPage('https://mrs-solar-yj6e.vercel.app/');
  console.log('Status code:', res.statusCode);
  
  // Find JS bundles referenced in index.html
  const matches = res.data.match(/\/assets\/index-[a-zA-Z0-9_\-]+\.js/g);
  console.log('Found index bundles:', matches);
  
  if (matches && matches.length > 0) {
    const bundleUrl = 'https://mrs-solar-yj6e.vercel.app' + matches[0];
    console.log('Fetching bundle:', bundleUrl);
    const bundleRes = await fetchPage(bundleUrl);
    
    // Check if the old duplicate links exist in the bundle
    const hasAddCustomerInLinks = bundleRes.data.includes('tab=add-customer');
    const hasAddWorkerInLinks = bundleRes.data.includes('tab=add-worker');
    
    console.log('Contains tab=add-customer in nav:', hasAddCustomerInLinks);
    console.log('Contains tab=add-worker in nav:', hasAddWorkerInLinks);
    
    if (!hasAddCustomerInLinks && !hasAddWorkerInLinks) {
      console.log('SUCCESS: Duplicate links have been completely removed from the live bundle!');
    } else {
      console.log('Still showing old bundle, Vercel might still be building...');
    }
  }
}

verify().catch(console.error);
