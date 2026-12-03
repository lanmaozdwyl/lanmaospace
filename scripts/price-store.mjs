import {readFileSync,writeFileSync} from 'node:fs';
const catalogFile=new URL('../products.json',import.meta.url);
const catalog=JSON.parse(readFileSync(catalogFile,'utf8'));
const costs=JSON.parse(readFileSync(new URL('./store-pricing.json',import.meta.url),'utf8'));
const check=process.argv.includes('--check');
const names=new Set();
for(const {name,cost,targetPercent} of costs){
    if(names.has(name)||!Number.isFinite(cost)||cost<=0||!Number.isFinite(targetPercent)||targetPercent<5||targetPercent>15)throw Error('无效定价：'+name);
    names.add(name);
    const row=catalog.find(p=>p.name===name);
    if(!row)throw Error('目录中找不到：'+name);
    const price=Math.round(cost/(1-targetPercent/100)*100)/100;
    const margin=(price-cost)/price;
    if(margin<0.05 || margin>0.15)throw Error('取整后毛利率超出范围：'+name);
    if(check && price!==row.price)throw Error('售价与成本表不符：'+name);
    row.price=price;
}
if(catalog.some(p=>p.price!==null&&!names.has(p.name)))throw Error('有标价商品缺少成本依据');
if(!check)writeFileSync(catalogFile,JSON.stringify(catalog,null,2)+'\n');
console.log('已核价',costs.length,'项');
