import {readFileSync,writeFileSync} from 'node:fs';
const catalogFile=new URL('../products.json',import.meta.url);
const catalog=JSON.parse(readFileSync(catalogFile,'utf8'));
const costs=JSON.parse(readFileSync(new URL('./store-pricing.json',import.meta.url),'utf8'));
const check=process.argv.includes('--check');
const names=new Set();
for(const {name,cost,targetPercent,units=1,priceDecimals=0} of costs){
    if(names.has(name)||!Number.isFinite(cost)||cost<=0||!Number.isFinite(targetPercent)||targetPercent<5||targetPercent>15)throw Error('无效定价：'+name);
    names.add(name);
    const row=catalog.find(p=>p.name===name);
    if(!row)throw Error('目录中找不到：'+name);
    if(!Number.isSafeInteger(units)||units<1)throw Error('无效销售数量：'+name);
    const costCents=Math.round(cost*100)*units;
    if(![0,2].includes(priceDecimals))throw Error('无效价格精度：'+name);
    const scale=10**priceDecimals;
    const minimum=Math.ceil(costCents*scale/95);
    const maximum=Math.floor(costCents*scale/85);
    if(minimum>maximum)throw Error('当前规格没有满足 5%–15% 毛利的可用售价：'+name);
    const price=Math.min(maximum,Math.max(minimum,Math.round(costCents*scale/(100-targetPercent))))/scale;
    if((row.units??1)!==units)throw Error('商品交付数量与成本表不符：'+name);
    if(check && price!==row.price)throw Error('售价与成本表不符：'+name);
    row.price=price;
}
if(catalog.some(p=>p.price!==null&&!names.has(p.name)))throw Error('有标价商品缺少成本依据');
if(!check)writeFileSync(catalogFile,JSON.stringify(catalog,null,2)+'\n');
console.log('已核价',costs.length,'项');
