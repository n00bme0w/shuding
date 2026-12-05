const path = require('node:path');
const crypto = require('node:crypto');
const load = require('./load-typescript.cjs').createTsLoader();
const { DocumentKnowledgeService } = load(path.resolve('src/features/knowledge/service.ts'));
const { CONTENT_PROFILE, knowledgeChunks } = load(path.resolve('src/shared/knowledge.ts'));

function memoryRepository() {
  const documents=new Map(), pages=new Map(), states=new Map(), chunks=new Map(), vectors=new Map();
  const pageKey=(book,index)=>book+':'+index;
  const list=book=>[...chunks.values()].filter(item=>item.bookId===book);
  return { documents,pages,states,vectors,
    getDocument:book=>documents.get(book)??null, putDocument:value=>documents.set(value.bookId,structuredClone(value)),
    getPage:(book,index)=>pages.get(pageKey(book,index))??null,
    putPage(input) {
      const revision=crypto.createHash('sha256').update(JSON.stringify([input.source,input.text,input.ocr?.createdAt])).digest('hex');
      const key=pageKey(input.bookId,input.pageIndex), old=pages.get(key);if(old?.revision===revision)return old;
      const page={...input,revision,updatedAt:new Date().toISOString()};pages.set(key,page);
      for(const [id,chunk] of chunks)if(chunk.bookId===input.bookId&&chunk.pageIndex===input.pageIndex){chunks.delete(id);for(const vectorKey of vectors.keys())if(vectorKey.startsWith(id+':'))vectors.delete(vectorKey);}
      knowledgeChunks(input.text).forEach((chunk,chunkIndex)=>{const id=key+':'+chunkIndex+':'+revision;chunks.set(id,{id,bookId:input.bookId,pageIndex:input.pageIndex,chunkIndex,text:chunk.text,revision,start:chunk.start,end:chunk.end});});
      return page;
    },
    getStatus:book=>states.get(book)??null,putStatus:value=>states.set(value.bookId,structuredClone(value)),
    prepared:book=>[...pages.values()].filter(page=>page.bookId===book).length,
    statistics(book){const count=this.prepared(book);return{prepared:count,indexed:count,chunks:list(book).length};},
    pageSummaries:book=>[...pages.values()].filter(page=>page.bookId===book).map(page=>({pageIndex:page.pageIndex,revision:page.revision,characters:page.text.length})),
    chunks:list,lexical:(book,query,limit)=>list(book).filter(chunk=>chunk.text.includes(query)).slice(0,limit).map(chunk=>({...chunk,score:1,method:'lexical'})),
    vectorCount:(book,profile)=>list(book).filter(chunk=>vectors.has(chunk.id+':'+profile)).length,
    missingVectors:(book,profile,limit)=>list(book).filter(chunk=>!vectors.has(chunk.id+':'+profile)).slice(0,limit),
    putVectors(profile,rows,values){if(rows.length!==values.length||values.some(vector=>!vector?.length||vector.some(value=>!Number.isFinite(value))))throw Error('invalid vectors');rows.forEach((row,index)=>vectors.set(row.id+':'+profile,values[index]));},
    async nearest(book,profile,query,limit){return list(book).filter(chunk=>vectors.has(chunk.id+':'+profile)).map(chunk=>{const value=vectors.get(chunk.id+':'+profile);return{...chunk,score:value.reduce((sum,item,index)=>sum+item*query[index],0),method:'semantic'};}).sort((a,b)=>b.score-a.score).slice(0,limit);}
  };
}
function fixture(options={}) {
  const texts=options.texts??['First page.','Second page.','Third page.'], calls=[], repository=options.repository??memoryRepository();
  const document={bookId:'book',kind:'pdf',title:'Fixture book',pageCount:texts.length,sections:options.sections??[],profile:CONTENT_PROFILE};
  const processor={async describe(bookId){return{...document,bookId};},async page(bookId,pageIndex,settings,signal){calls.push(pageIndex);if(options.page)return options.page(bookId,pageIndex,settings,signal);const text=texts[pageIndex];if(text instanceof Error)throw text;return{bookId,pageIndex,text,source:'native'};},dispose(){}};
  const embeddings=options.embeddings??{async start(){return null;},async embed(){throw Error('no model');}};
  const service=new DocumentKnowledgeService(repository,processor,embeddings);return{service,repository,processor,document,calls,texts};
}
module.exports={fixture,memoryRepository,load};
