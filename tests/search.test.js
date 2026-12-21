const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = file => readFileSync(path.join(__dirname, "..", file), "utf8");
const librarySearch = vm.runInNewContext(read("site/search.js") + "\nLibrarySearch");
const search = librarySearch.create(
  JSON.parse(read("config/search-terms.json")),
  JSON.parse(read("config/journal-search-aliases.json"))
);
const matches = (query, paper) => search.score(paper, search.parse(query)) >= 0;

test("AMIE matches the diagnostic system without including author names like Jamie", () => {
  assert.ok(matches("AMIE",{abstractEn:"We tested AMIE."}));
  assert.ok(matches("amie",{abstractKeywordsZh:["AMIE","对话式诊断"]}));
  assert.ok(!matches("AMIE",{authors:["Jamie Chen"]}));
});

const family = {id:"lancet", label:"柳叶刀系列",
  journals:["The Lancet", "eBioMedicine", "The Lancet Digital Health"]};
const directory = librarySearch.create([], {
  "The Lancet":["柳叶刀","柳叶刀杂志"], "eBioMedicine":["电子生物医学"],
  "The Lancet Digital Health":["柳叶刀数字健康"], "MIS Quarterly":["MISQ"]
}, [{id:"utd24", label:"UTD24", journals:["MIS Quarterly"]}, family]);

test("Lancet directory searches return the entire watchlist in order, including empty journals", () => {
  const entries = [
    {name:"The Lancet Digital Health", groups:["lancet"], count:30},
    {name:"eBioMedicine", groups:["lancet"], count:0},
    {name:"MIS Quarterly", groups:["utd24"], count:20},
    {name:"The Lancet", groups:["lancet"], count:2}
  ];
  const names = (query, group) => Array.from(directory.directoryRows(entries,query,group), row => row.name);
  for (const q of ["柳叶刀","Lancet","LANCET","柳叶刀系列"]) assert.deepEqual(names(q),family.journals);
  assert.deepEqual(names("","lancet"),family.journals);
  for (const q of ["The Lancet","《柳叶刀》","柳叶刀杂志"]) assert.deepEqual(names(q),["The Lancet"]);
  assert.deepEqual(names("柳叶刀数字健康"),["The Lancet Digital Health"]);
  assert.deepEqual(names("柳叶刀","utd24"),[]);
  assert.deepEqual(names("MISQ"),["MIS Quarterly"]);
  assert.equal(names("")[0],"The Lancet Digital Health");
});

test("paper searches distinguish the Lancet family keyword from a specific journal", () => {
  const match = (query, journal, title = "") => directory.score({journal,title},directory.parse(query)) >= 0;
  for (const name of family.journals) assert.ok(match("柳叶刀系列",name));
  assert.ok(match("柳叶刀系列 imaging","eBioMedicine","Medical imaging"));
  assert.ok(!match("柳叶刀系列 imaging","eBioMedicine","Cancer screening"));
  assert.ok(!match("柳叶刀系列","Other Journal","The Lancet 柳叶刀系列"));
  assert.ok(match("柳叶刀","The Lancet"));
  assert.ok(!match("柳叶刀","The Lancet Digital Health"));
  assert.ok(!match("The Lancet","The Lancet Digital Health"));
  assert.ok(match("柳叶刀数字健康","The Lancet Digital Health"));
});

test("Chinese words outside the synonym list can match the translated title or full abstract", () => {
  const paper = {title:"A field study", titleZh:"错峰挂号的田野研究", abstractZh:"受访者在等候区经历了反复折返。"};
  for (const query of ["错峰挂号", "反复折返", "错峰挂号 反复折返"]) assert.ok(matches(query,paper));
  assert.ok(!matches("错峰挂号 橙色长颈鹿",paper));
  assert.ok(matches("field study",paper));
  const hits = [];
  search.score(paper,search.parse("反复折返"),hits);
  assert.ok(hits.some(evidence => evidence.includes("中文摘要")));
});

test("abstract-derived keywords are identified separately from translated abstract prose", () => {
  const paper = {title:"A case study",abstractKeywordsZh:["门诊预约"]};
  const hits = [];
  assert.ok(search.score(paper,search.parse("门诊预约"),hits) >= 0);
  assert.ok(hits.every(hit => hit.includes("摘要关键词")));
});

test("unquoted Chinese journal aliases can also be searched inside the translated paper", () => {
  const paper = {journal:"Other Journal",titleZh:"管理科学视角下的创新"};
  assert.ok(matches("管理科学",paper));
  assert.ok(!matches("《管理科学》",paper));
});

test("connected Chinese concepts must both match and can match different metadata fields", () => {
  const paper = {title:"How patients receive a diagnosis", summary:"Researchers compared levels of trust."};
  const hits = [];
  assert.ok(search.score(paper, search.parse("患者的信任"), hits) >= 0);
  assert.ok(hits.some(hit => hit.includes("patients")));
  assert.ok(hits.some(hit => hit.includes("trust")));
  assert.ok(!matches("患者的信任", {title:"Patient-centered workflows"}));
  assert.ok(!matches("患者的信任", {title:"Consumer trust in marketing"}));
});

test("mixed Chinese and English accept full-width punctuation but short acronyms need word boundaries", () => {
  const query = "患者（ＡＩ）信任";
  assert.ok(matches(query, {title:"Patients’ trust in artificial intelligence"}));
  assert.ok(matches(query, {title:"Trust in AI-assisted care", summary:"Patients evaluated the system."}));
  assert.ok(!matches(query, {title:"Patient trust after failed treatment"}));
});

test("a DOI and its resolver URL match only that complete identifier", () => {
  const doi = "10.1016/j.ijhcs.2026.103824";
  const same = {doi, title:"When AI disagrees"};
  for (const query of [doi, "https://doi.org/" + doi, "DOI: " + doi.toUpperCase()]) {
    assert.ok(matches(query, same));
    assert.ok(!matches(query, {doi:doi + "1", title:doi}));
  }
});

test("unknown names stay literal even inside a recognized Chinese query", () => {
  const query = "蚂蚁阿福的信任";
  assert.ok(matches(query, {title:"Trust in health chatbots", summary:"组会讨论蚂蚁阿福。"}));
  assert.ok(!matches(query, {title:"Trust in health chatbots"}));
});

test("journal aliases and acronyms select the journal, not a mention in another title", () => {
  const journal = "Journal of Medical Internet Research";
  for (const query of ["《医学互联网研究杂志》", "JMIR"]) {
    assert.ok(matches(query, {journal, title:"Engagement with digital care"}));
    assert.ok(!matches(query, {journal:"Nature Medicine", title:"A bibliometric study of " + journal}));
  }
  assert.ok(matches("管理信息系统季刊", {journal:"MIS Quarterly"}));
});

test("the NLP term is not split into the Chinese journal name for Nature", () => {
  assert.ok(matches("自然语言处理", {journal:"Science", title:"Natural language processing in health care"}));
  assert.ok(!matches("自然语言处理", {journal:"Nature", title:"A survey of treatment outcomes"}));
  assert.ok(matches("《自然》", {journal:"Nature"}));
});

test("digital humans and digital twins retrieve distinct concepts", () => {
  const human = {title:"The role of virtual humans in coaching"};
  const twin = {title:"Adoption of digital twins for remote monitoring"};
  assert.ok(matches("数字人", human));
  assert.ok(!matches("数字人", twin));
  assert.ok(matches("数字孪生", twin));
  assert.ok(!matches("数字孪生", human));
});
