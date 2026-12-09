import test from 'node:test';
import assert from 'node:assert/strict';
import {pgNetDistribution,pgNormalCdf} from './helpers/pg-math.mjs';
const base={grossMedian:1.15,taxBasis:1,sigma:.4,capital:5000,taxRate:.33,spread:.01,buyFee:1,sellFee:1};
test('post-tax cost never changes tax basis or expected tax, including deductible trading fees',()=>{
 for(const deductibleFees of [false,true]){
 const a=pgNetDistribution({...base,deductibleFees}),b=pgNetDistribution({...base,deductibleFees,postTaxCost:.01});
 assert.equal(a.taxBasis,b.taxBasis);assert.equal(a.expectedTax,b.expectedTax);
 for(const key of ['meanNet','medianNet','p10Net','p90Net'])assert.ok(Math.abs(a[key]-b[key]-.01)<1e-14,key);
 assert.ok(b.probabilityProfit<a.probabilityProfit);
 }
});
test('probability uses the exact post-tax break-even threshold',()=>{
 const z=pgNetDistribution({...base,postTaxCost:.02});
 const threshold=(1+z.exitCost+.02-base.taxRate*z.taxBasis)/(1-base.taxRate);
 const p=pgNormalCdf((Math.log(z.medianFinal)-Math.log(threshold))/base.sigma);
 assert.ok(Math.abs(p-z.probabilityProfit)<1e-14);
});
test('deterministic exact break-even and full tax remain strict profit tests',()=>{
 const z=pgNetDistribution({grossMedian:1.5,taxBasis:1,sigma:0,buyFee:0,sellFee:0,taxRate:.5,postTaxCost:.25});
 assert.equal(z.meanNet,0);assert.equal(z.probabilityProfit,0);
 assert.equal(pgNetDistribution({...base,taxRate:1,postTaxCost:.01}).probabilityProfit,0);
});
test('non-taxable break-even branch still includes post-tax cash cost',()=>{
 const z=pgNetDistribution({...base,taxBasis:3,postTaxCost:.02});
 const p=pgNormalCdf((Math.log(z.medianFinal)-Math.log(1+z.exitCost+.02))/base.sigma);
 assert.ok(Math.abs(p-z.probabilityProfit)<1e-14);
});
test('post-tax mean and probability match independent numerical outcome integration',()=>{
 const z=pgNetDistribution({...base,postTaxCost:.01});
 let mean=0,prob=0; const n=200000,dz=16/n;
 for(let i=0;i<n;i++){
  const normal=-8+(i+.5)*dz,w=Math.exp(-normal*normal/2)/Math.sqrt(2*Math.PI)*dz;
  const final=z.medianFinal*Math.exp(base.sigma*normal);
  const net=final-1-z.exitCost-.01-base.taxRate*Math.max(0,final-z.taxBasis);
  mean+=net*w;if(net>0)prob+=w;
 }
 assert.ok(Math.abs(mean-z.meanNet)<2e-7);
 assert.ok(Math.abs(prob-z.probabilityProfit)<3e-5);
});
test('invalid post-tax costs remain unavailable',()=>{
 for(const postTaxCost of [-1,NaN,Infinity,null])assert.equal(pgNetDistribution({...base,postTaxCost}),null);
});
