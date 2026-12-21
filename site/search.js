/* Bilingual metadata search for the static catalog. */
const LibrarySearch = (() => {
  "use strict";
  const han = /\p{Script=Han}/u;
  const clean = value => String(value || "").normalize("NFKC").toLowerCase()
    .replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const journalKey = name => clean(name).replace(/^the /, "");
  const aliasKey = name => clean(name).replace(/(\p{Script=Han}) +(?=\p{Script=Han})/gu, "$1");
  const connectors = new Set(["的", "与", "與", "和", "及", "对", "對", "中的", "关于", "關於", "对于", "對於"]);
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh-CN",{granularity:"word"}) : null;
  const acronyms = new Set("ai amie genai llm llms nlp ehr ehrs emr emrs rct rcts rag vr ar".split(" "));

  function create(vocabulary, journalNames, groups = []) {
    const aliases = new Map();
    const beginnings = new Map();
    for (const entry of vocabulary) {
      const english = [...new Set(entry.en.map(clean))];
      const forms = [...english, ...entry.zh.map(clean)];
      for (const name of entry.zh.map(clean)) {
        aliases.set(name, forms);
        if (!beginnings.has(name[0])) beginnings.set(name[0], []);
        beginnings.get(name[0]).push(name);
      }
      for (const abbr of english.filter(term => acronyms.has(term))) {
        if (!aliases.has(abbr)) aliases.set(abbr, forms);
      }
    }
    for (const words of beginnings.values()) words.sort((a,b) => b.length - a.length);
    const journalByAlias = new Map();
    const namesByJournal = new Map();
    for (const [name, names] of Object.entries(journalNames)) {
      const key = journalKey(name);
      namesByJournal.set(key, names);
      for (const alias of [name, ...names]) journalByAlias.set(aliasKey(alias), key);
    }
    const groupNames = new Map(groups.map(g => [g.id,g.label]));
    const lancet = groups.find(g => g.id === "lancet");
    const lancetOrder = new Map(lancet?.journals.map((name,i) => [journalKey(name),i]));
    const aliasesFor = name => namesByJournal.get(journalKey(name)) || [];
    function directoryRows(entries, input, group = "") {
      const query = aliasKey(input);
      const family = lancet && !input.trim().startsWith("《") &&
        ["柳叶刀", "lancet", lancet.label].includes(query);
      const exact = journalByAlias.get(query);
      const terms = clean(input).split(" ").filter(Boolean);
      const rows = [...entries].filter(row => {
        if (group && !row.groups.includes(group)) return false;
        if (family) return row.groups.includes(lancet.id);
        if (exact) return journalKey(row.name) === exact;
        const text = clean([row.name,...aliasesFor(row.name),...row.groups.map(id => groupNames.get(id))].join(" "));
        return terms.every(word => text.includes(word));
      });
      if (family || group === lancet?.id) {
        return rows.sort((a,b) => lancetOrder.get(journalKey(a.name)) - lancetOrder.get(journalKey(b.name)));
      }
      return rows.sort((a,b) => b.count-a.count || a.name.localeCompare(b.name,"en"));
    }

    function parse(input) {
      const text = clean(input);
      if (!text) return [];
      const doi = input.trim().match(/^(?:(?:https?:\/\/(?:dx\.)?doi\.org\/)|(?:doi:\s*))?(10\.\d{4,9}\/\S+)$/i);
      if (doi) return [{label:doi[1], doi:doi[1].toLowerCase()}];
      const terms = [];
      const emit = label => {
        const forms = aliases.get(label);
        terms.push({label, forms:forms || [label], literal:!forms && !acronyms.has(label)});
      };
      const title = journalByAlias.get(aliasKey(input));
      const explicitJournal = input.trim().startsWith("《");
      if (title && (!aliases.has(text) || explicitJournal)) {
        return [{label:input.trim(), journal:title, textAlias:!explicitJournal && han.test(text) ? text : ""}];
      }
      for (const word of text.split(" ")) {
        if (word === lancet?.label) {
          terms.push({label:word, family:lancetOrder});
          continue;
        }
        if (journalByAlias.has(word) && !aliases.has(word) && (han.test(word) || word.length <= 4)) {
          terms.push({label:word, journal:journalByAlias.get(word), textAlias:han.test(word) ? word : ""});
          continue;
        }
        let offset = 0;
        let unknown = "";
        const flush = () => {
          if (unknown && !connectors.has(unknown)) {
            const words = segmenter ? [...segmenter.segment(unknown)].map(item => item.segment) : [unknown];
            for (const part of words) if (!connectors.has(part)) emit(part);
          }
          unknown = "";
        };
        while (offset < word.length) {
          const known = beginnings.get(word[offset])?.find(alias => word.startsWith(alias,offset));
          if (known) {
            flush();
            emit(known);
            offset += known.length;
          } else if (!han.test(word[offset])) {
            flush();
            let end = offset + 1;
            while (end < word.length && !han.test(word[end])) end++;
            emit(word.slice(offset,end));
            offset = end;
          } else {
            unknown += word[offset++];
          }
        }
        flush();
      }
      if (!terms.length) emit(text);
      if (han.test(text)) terms[0].phrase = text;
      return terms;
    }

    const index = new WeakMap();
    function fieldsFor(p) {
      if (!index.has(p)) {
        const fields = [
          ["中文题名",p.titleZh,14], ["题名",p.title,12], ["中文摘要",p.abstractZh,8], ["原摘要",p.abstractEn,8],
          ["摘要关键词",(p.abstractKeywordsZh || []).join(" "),6], ["选读标签",p.label,7], ["选读说明",p.summary,5],
          ["研究设计",p.kind,5], ["专题",p.topic,3], ["期刊",p.journal,3],
          ["作者",(p.authors || []).join(" "),3], ["DOI",p.doi,2]
        ];
        index.set(p, fields.filter(([,v]) => v).map(([name,v,weight]) => ({name,text:" "+clean(v)+" ",weight})));
      }
      return index.get(p);
    }
    function score(p, terms, hits) {
      let total = 0;
      for (const term of terms) {
        if (term.doi) return p.doi?.toLowerCase() === term.doi ? 100 : -1;
        if (term.journal || term.family) {
          const matched = [p.journal,p.annualJournal].find(j => j &&
            (term.family ? term.family.has(journalKey(j)) : journalKey(j) === term.journal));
          if (matched) {
            total += 14;
            if (hits) hits.push("期刊 · "+matched);
          } else {
            const field = term.textAlias && fieldsFor(p).find(f =>
              (f.name === "中文题名" || f.name === "中文摘要") && f.text.includes(term.textAlias));
            if (!field) return -1;
            total += field.weight;
            if (hits) hits.push(term.textAlias+"（"+field.name+"）");
          }
          continue;
        }
        let best = 0, evidence = "";
        for (const field of fieldsFor(p)) {
          if (field.weight <= best) continue;
          const form = term.forms.find(f => {
            if (han.test(f) || (term.literal && f.length > 3)) return field.text.includes(f);
            return field.text.includes(" "+f+" ");
          });
          if (form) {
            best = field.weight;
            evidence = (form === term.label ? form : term.label+" → "+form)+"（"+field.name+"）";
          }
        }
        if (!best) return -1;
        total += best;
        if (hits) hits.push(evidence);
      }
      const phrase = terms[0]?.phrase;
      if (phrase && terms.length > 1) {
        const exact = fieldsFor(p).find(f => (f.name === "中文题名" || f.name === "中文摘要") && f.text.includes(phrase));
        if (exact) total += exact.weight;
      }
      return total;
    }
    return {parse, score, groupNames, directoryRows, journalNames:aliasesFor,
      exactJournal:input => journalByAlias.get(aliasKey(input))};
  }
  return {create,clean,journalKey};
})();
