/**
 * site-content.mjs — Beyond the Classroom 站点骨架内容定义。
 * 结构对齐 beyond-the-classroom.html；文案与图片均为占位，待客户提供后替换。
 *
 * 每个页面：{ sections: [ { name, bg, grid, items: [...] } ] }
 *   grid:  { rows, cols, pad:{top,bottom,left,right}, gapPx }
 *          cols 可传数字（等宽）或权重数组（如 [1,2] 表示 1fr 2fr）
 *   items: { row, rowSpan?, col, colSpan?, html, marginTop? }
 */

// ---- 设计令牌（取自 HTML 原稿） ----
const C = {
  paper: '#f5f3ee',
  ink: '#171717',
  accent: '#8b1e25',
  tag: '#a13b43',
  gold: '#d4c3a3',
  line: '#ded8ce',
  muted: '#666666',
  white: '#ffffff'
};

const body = (t, extra = '') =>
  `<p style="font-family:Arial,sans-serif;font-size:16px;line-height:1.8;color:#444;margin:0 0 14px;${extra}">${t}</p>`;

const tag = (t, color = C.tag) =>
  `<p style="font-family:Arial,sans-serif;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:${color};font-weight:700;margin:0 0 10px">${t}</p>`;

const h1 = (t, color = C.ink) =>
  `<h1 style="font-family:Georgia,serif;font-size:64px;line-height:1.1;color:${color};margin:0 0 18px;font-weight:400">${t}</h1>`;

const h2 = (t, color = C.ink) =>
  `<h2 style="font-family:Georgia,serif;font-size:31px;line-height:1.25;color:${color};margin:0 0 14px;font-weight:400">${t}</h2>`;

const h3 = (t, color = C.ink) =>
  `<h3 style="font-family:Georgia,serif;font-size:21px;line-height:1.3;color:${color};margin:0 0 10px;font-weight:400">${t}</h3>`;

const btn = (t, primary = true) =>
  `<a style="display:inline-block;background:${primary ? C.accent : 'transparent'};color:${primary ? '#fff' : C.ink};border:1px solid ${primary ? C.accent : '#c9c2b6'};padding:14px 22px;margin:10px 10px 0 0;font-family:Arial,sans-serif;font-size:12px;font-weight:700;letter-spacing:1.5px;text-decoration:none">${t}</a>`;

const card = (label, title, desc) =>
  `<div style="width:100%;margin:0 0 18px 0;border:1px solid ${C.line};background:#fff;padding:22px;box-sizing:border-box">
     <div style="height:60px;background:#171717;color:${C.gold};font-size:28px;text-align:center;line-height:60px;margin:0 0 14px">&#9670;</div>
     ${tag(label)}
     ${h3(title)}
     ${body(desc, 'font-size:14px')}
     <a style="display:inline-block;background:${C.accent};color:#fff;padding:12px 18px;font-family:Arial,sans-serif;font-size:11px;font-weight:700;letter-spacing:1.5px;text-decoration:none">EXPLORE STORY</a>
   </div>`;

// 三列等宽卡片组。用 table 而不是 flex/grid：
// 编译清洗会剥离 flex-wrap / flex 简写 / grid-template-columns，但保留 table 布局，
// 且 table 在窄屏会自然压缩，配合 width:100% 的卡片实现移动端纵向阅读。
const cardRow = (cards) =>
  `<table style="width:100%;border-collapse:separate;border-spacing:18px 0;table-layout:fixed"><tr>` +
  cards.map((c) => `<td style="vertical-align:top;width:33.33%">${c}</td>`).join('') +
  `</tr></table>`;


const placeholder = (label) =>
  `<div style="background:#e8e0d6;border:1px dashed #b6a69b;padding:60px 16px;text-align:center;color:#74665e;font-family:Arial,sans-serif;font-size:13px;letter-spacing:1px">${label}<br/>Photo to be added</div>`;

// ---- Home ----
const home = {
  sections: [
    {
      name: 'Hero',
      bg: C.ink,
      grid: { rows: 3, cols: 1, pad: { top: 110, bottom: 110, left: 100, right: 100 } },
      items: [
        { row: 1, col: 1, html: tag('Special edition / Student film', '#e5b5a1') },
        { row: 2, col: 1, html: h1('From Classroom<br/>to Screen.', C.white) },
        {
          row: 3,
          col: 1,
          html:
            `<p style="font-family:Arial,sans-serif;font-size:18px;line-height:1.8;color:#f0e8dc;margin:0 0 6px">How ONE MORE HAND brings student creativity beyond the classroom.</p>` +
            `<p style="font-family:Georgia,serif;font-style:italic;font-size:16px;color:${C.gold};margin:0 0 18px">One more hand. Never the last.</p>` +
            btn('READ THE STORY') +
            btn('WATCH THE VIDEO', false)
        }
      ]
    },
    {
      name: 'Intro',
      bg: C.paper,
      grid: { rows: 3, cols: 1, pad: { top: 70, bottom: 70, left: 210, right: 210 } },
      items: [
        { row: 1, col: 1, html: tag('Our story') },
        { row: 2, col: 1, html: h2('Learning Beyond the Classroom') },
        {
          row: 3,
          col: 1,
          html: body(
            'Student assignments do not have to end with a grade. We explore how university students transform classroom knowledge into creative experiences and meaningful stories.'
          )
        }
      ]
    },
    {
      name: 'Stories',
      bg: C.paper,
      grid: { rows: 1, cols: 1, pad: { top: 20, bottom: 60, left: 100, right: 100 } },
      items: [
        {
          row: 1,
          col: 1,
          html:
            tag('Discover our coverage') +
            h2('Explore Our Stories') +
            cardRow([
              card('Feature', 'From Assignment to Audience', 'Discover the creative journey behind ONE MORE HAND.'),
              card('Opinion', 'Should Student Work Go Public?', 'Explore the role of public showcases in practical education.'),
              card('Video', 'Behind the Screen', 'A closer look at filmmaking and teamwork.')
            ])
        }
      ]
    },
    {
      name: 'Spotlight',
      bg: C.ink,
      grid: { rows: 1, cols: 1, pad: { top: 60, bottom: 60, left: 100, right: 100 } },
      items: [
        {
          row: 1,
          col: 1,
          html:
            `<table style="width:100%;border-collapse:collapse;table-layout:auto"><tr>` +
            `<td style="vertical-align:top;width:250px;padding-right:32px">` +
            `<div style="background:#74232a;color:${C.gold};text-align:center;padding:56px 20px">` +
            `<div style="font-size:40px;margin:0 0 10px">&#9824;</div>` +
            `<div style="font-family:Georgia,serif;font-size:28px;line-height:1.15;letter-spacing:2px">ONE MORE<br/>HAND</div>` +
            `<div style="font-family:Arial,sans-serif;font-size:11px;letter-spacing:2px;margin-top:18px;opacity:.75">Concept artwork placeholder</div>` +
            `</div></td>` +
            `<td style="vertical-align:top">` +
            tag('Student project spotlight', '#e5b5a1') +
            h2('ONE MORE HAND', C.white) +
            `<p style="font-family:Arial,sans-serif;font-size:13px;letter-spacing:1.5px;color:${C.gold};margin:0 0 14px;text-transform:uppercase">Psychological Thriller &middot; Student Short Film</p>` +
            body(
              "Jackson's ordinary life changes after a card game with friends. As gambling becomes increasingly difficult to control, he faces the consequences of his choices.",
              'color:#d9d2c6'
            ) +
            btn('EXPLORE THE FILM') +
            `</td></tr></table>`
        }
      ]
    }
  ]
};

// ---- 通用文章页骨架 ----
const articlePage = (tagText, title, dek, blocks) => ({
  sections: [
    {
      name: 'Article',
      bg: C.paper,
      grid: { rows: blocks.length + 3, cols: 1, pad: { top: 70, bottom: 80, left: 210, right: 210 } },
      items: [
        { row: 1, col: 1, html: tag(tagText) },
        { row: 2, col: 1, html: h1(title) },
        { row: 3, col: 1, html: `<p style="font-family:Arial,sans-serif;font-size:18px;color:${C.muted};margin:0 0 8px;line-height:1.7">${dek}</p><p style="font-family:Arial,sans-serif;font-size:12px;color:#888;border-bottom:1px solid #ccc;padding-bottom:14px;margin:0 0 30px;letter-spacing:1px">BEYOND THE CLASSROOM &middot; EDITORIAL DRAFT</p>` },
        ...blocks.map((b, i) => ({ row: i + 4, col: 1, html: b }))
      ]
    }
  ]
});

const feature = articlePage(
  'Feature / Student creativity',
  'From Classroom to Screen: The Story Behind ONE MORE HAND',
  'How student filmmakers transform academic assignments into meaningful creative experiences.',
  [
    placeholder('Film poster placeholder'),
    body(
      'For many university students, completing an assignment means submitting their work and waiting for a grade. But what happens when a classroom project becomes something that can be shared with a wider audience?'
    ),
    h2('The Story Behind ONE MORE HAND'),
    body(
      'Jackson, an ordinary office worker, becomes involved in gambling after joining a card game with friends. A mysterious figure named Jack encourages him to continue.'
    ),
    h2('From Assignment to Creative Project'),
    body(
      'Filmmaking requires students to turn ideas into visual stories through scriptwriting, planning, performance, filming and editing.'
    ),
    `<div style="background:#eae4da;border-left:4px solid ${C.accent};padding:16px;margin:0 0 18px;font-family:Arial,sans-serif;font-size:14px;line-height:1.7">Reporting to complete: course name, team details and creative inspiration.</div>`,
    h2('Behind the Production'),
    placeholder('Production stills'),
    h2('Voices Behind the Film'),
    `<div style="background:#eae4da;border-left:4px solid ${C.accent};padding:16px;margin:0 0 12px;font-family:Arial,sans-serif;font-size:14px;line-height:1.7">Director / Producer — insert verified interview quotation.</div>`,
    `<div style="background:#eae4da;border-left:4px solid ${C.accent};padding:16px;margin:0 0 18px;font-family:Arial,sans-serif;font-size:14px;line-height:1.7">Actor / Production Team Member — insert verified interview quotation.</div>`,
    h2('More Than an Assignment'),
    body('ONE MORE HAND raises questions about the value of student creativity and practical learning.'),
    btn('READ OUR OPINION') + btn('WATCH THE VIDEO', false)
  ]
);

const opinion = articlePage(
  'Opinion / Education & creativity',
  'Should Public Showcases Be Part of Practical University Courses?',
  'Why student assignments deserve a life beyond grades.',
  [
    body('Universities should provide more opportunities for students to share creative work publicly.'),
    h2('Creating More Authentic Learning Experiences'),
    body('Creating for real audiences encourages students to consider how their ideas and messages may be understood.'),
    h2('Learning Through Audience Feedback'),
    body('Audience responses can help students reflect on creative choices and identify areas for improvement.'),
    h2('Preparing Students for Future Careers'),
    body('Creative projects can become part of a professional portfolio, demonstrating practical skills and collaboration.'),
    h2('Public Showcases Should Not Become an Additional Burden'),
    body('Public exposure can create pressure, additional work and concerns about privacy and copyright.'),
    h2('Giving Student Work a Life Beyond the Classroom'),
    body('Universities could organise voluntary screenings, exhibitions and online showcases while respecting student ownership and preferences.'),
    `<div style="background:#eae4da;border-left:4px solid ${C.accent};padding:16px;margin:0 0 18px;font-family:Arial,sans-serif;font-size:14px;line-height:1.7">Editorial draft: supporting sources and author details to be added.</div>`,
    btn('READ THE RELATED FEATURE')
  ]
);

const video = articlePage(
  'Multimedia / Student stories',
  'Behind the Screen: The Making of ONE MORE HAND',
  'A closer look at creative learning, filmmaking and teamwork.',
  [
    `<div style="background:#101010;color:#fff;text-align:center;padding:90px 20px;font-family:Georgia,serif">
       <div style="font-size:52px;margin:0 0 10px">&#9655;</div>
       <div style="font-size:26px;letter-spacing:2px;margin:0 0 10px">BEHIND THE SCREEN</div>
       <div style="font-family:Arial,sans-serif;font-size:13px;opacity:.7">Original news video — not yet uploaded</div>
     </div>`,
    h2('About This Video'),
    body('This planned video explores the creative journey through interviews and behind-the-scenes footage.'),
    h2('Behind-the-Scenes Gallery'),
    placeholder('Behind-the-scenes gallery'),
    h2('Explore the Original Film'),
    btn('VISIT FILM WEBSITE')
  ]
);

const about = articlePage(
  'About our platform',
  'Student Voices. Real Stories.',
  'Meet the people and ideas behind Beyond the Classroom.',
  [
    h2('Who We Are'),
    body(
      'Beyond the Classroom is a student-led digital media project exploring creativity, practical learning and student experiences in higher education.'
    ),
    h2('Our Mission'),
    `<div style="display:flex;border-top:1px solid ${C.line};padding:14px 0;font-family:Arial,sans-serif"><div style="width:190px;font-weight:700;font-size:14px">Celebrate Creativity</div><div style="flex:1;font-size:14px;color:#555">Highlight student ideas and creative projects.</div></div>
     <div style="display:flex;border-top:1px solid ${C.line};padding:14px 0;font-family:Arial,sans-serif"><div style="width:190px;font-weight:700;font-size:14px">Explore Practical Learning</div><div style="flex:1;font-size:14px;color:#555">Connect knowledge with real-world experiences.</div></div>
     <div style="display:flex;border-top:1px solid ${C.line};padding:14px 0;font-family:Arial,sans-serif"><div style="width:190px;font-weight:700;font-size:14px">Share Student Voices</div><div style="flex:1;font-size:14px;color:#555">Present student experiences and perspectives.</div></div>
     <div style="display:flex;border-top:1px solid ${C.line};border-bottom:1px solid ${C.line};padding:14px 0;margin:0 0 24px;font-family:Arial,sans-serif"><div style="width:190px;font-weight:700;font-size:14px">Connect with Audiences</div><div style="flex:1;font-size:14px;color:#555">Bring stories beyond the classroom.</div></div>`,
    h2('Meet Our Team'),
    placeholder('Team member photos and names'),
    h2('Our Editorial Principles'),
    body('We aim to report accurately, distinguish opinion from factual reporting and respect privacy and creative ownership.'),
    h2('Get in Touch'),
    body('Group contact email: To be added.')
  ]
);

export const PAGES = { Home: home, Feature: feature, Opinion: opinion, Video: video, About: about };
export const TOKENS = C;

// ---------------------------------------------------------------- 文章页（单列长文）
// 结构：padded 单列，第 1 行 tag、第 2 行 h1、第 3 行 dek+meta、之后逐段
const articleGrid = (count) => ({ rows: count, cols: 1, pad: { top: 70, bottom: 80, left: 210, right: 210 } });

const dekHtml = (dek) =>
  `<p style="font-family:Arial,sans-serif;font-size:18px;color:${C.muted};margin:0 0 6px;line-height:1.7">${dek}</p>` +
  `<p style="font-family:Arial,sans-serif;font-size:12px;color:#888;margin:0 0 6px;letter-spacing:1px">BEYOND THE CLASSROOM &middot; EDITORIAL DRAFT</p>` +
  `<div style="height:1px;background:#cccccc;margin:10px 0 0"></div>`;

const note = (t) =>
  `<div style="background:#eae4da;border-left:4px solid ${C.accent};padding:18px;margin:0 0 18px;font-family:Arial,sans-serif;font-size:14px;line-height:1.7;color:#333">${t}</div>`;

const featureItems = [
  tag('Feature / Student creativity'),
  h1('From Classroom to Screen: The Story Behind ONE MORE HAND'),
  dekHtml('How student filmmakers transform academic assignments into meaningful creative experiences.'),
  placeholder('Film poster placeholder'),
  body('For many university students, completing an assignment means submitting their work and waiting for a grade. But what happens when a classroom project becomes something that can be shared with a wider audience?'),
  h2('The Story Behind ONE MORE HAND'),
  body('Jackson, an ordinary office worker, becomes involved in gambling after joining a card game with friends. A mysterious figure named Jack encourages him to continue.'),
  h2('From Assignment to Creative Project'),
  body('Filmmaking requires students to turn ideas into visual stories through scriptwriting, planning, performance, filming and editing.'),
  note('Reporting to complete: course name, team details and creative inspiration.'),
  h2('Behind the Production'),
  placeholder('Production stills'),
  h2('Voices Behind the Film'),
  note('Director / Producer — insert verified interview quotation.'),
  note('Actor / Production Team Member — insert verified interview quotation.'),
  h2('Beyond the Classroom'),
  body('Digital platforms, exhibitions and screenings can help student work reach wider audiences.'),
  h2('More Than an Assignment'),
  body('ONE MORE HAND raises questions about the value of student creativity and practical learning.'),
  btn('READ OUR OPINION') + btn('WATCH THE VIDEO', false)
];

const opinionItems = [
  tag('Opinion / Education & creativity'),
  h1('Should Public Showcases Be Part of Practical University Courses?'),
  dekHtml('Why student assignments deserve a life beyond grades.'),
  body('Universities should provide more opportunities for students to share creative work publicly.'),
  h2('Creating More Authentic Learning Experiences'),
  body('Creating for real audiences encourages students to consider how their ideas and messages may be understood.'),
  h2('Learning Through Audience Feedback'),
  body('Audience responses can help students reflect on creative choices and identify areas for improvement.'),
  h2('Preparing Students for Future Careers'),
  body('Creative projects can become part of a professional portfolio, demonstrating practical skills and collaboration.'),
  h2('Public Showcases Should Not Become an Additional Burden'),
  body('Public exposure can create pressure, additional work and concerns about privacy and copyright.'),
  h2('Giving Student Work a Life Beyond the Classroom'),
  body('Universities could organise voluntary screenings, exhibitions and online showcases while respecting student ownership and preferences.'),
  note('Editorial draft: supporting sources and author details to be added.'),
  btn('READ THE RELATED FEATURE')
];

const videoItems = [
  tag('Multimedia / Student stories'),
  h1('Behind the Screen: The Making of ONE MORE HAND'),
  dekHtml('A closer look at creative learning, filmmaking and teamwork.'),
  `<div style="background:#101010;color:#ffffff;text-align:center;padding:90px 20px;font-family:Georgia,serif">
     <div style="font-size:52px;margin:0 0 10px">&#9655;</div>
     <div style="font-size:26px;letter-spacing:2px;margin:0 0 10px">BEHIND THE SCREEN</div>
     <div style="font-family:Arial,sans-serif;font-size:13px;color:#bbbbbb">Original news video — not yet uploaded</div>
   </div>`,
  h2('About This Video'),
  body('This planned video explores the creative journey through interviews and behind-the-scenes footage.'),
  h2('Behind-the-Scenes Gallery'),
  placeholder('Developing the Story / On Set / Bringing Characters to Life / Behind the Final Cut'),
  h2('Explore the Original Film'),
  btn('VISIT FILM WEBSITE')
];

const aboutItems = [
  tag('About our platform'),
  h1('Student Voices. Real Stories.'),
  dekHtml('Meet the people and ideas behind Beyond the Classroom.'),
  h2('Who We Are'),
  body('Beyond the Classroom is a student-led digital media project exploring creativity, practical learning and student experiences in higher education.'),
  h2('Our Mission'),
  `<div style="border-top:1px solid ${C.line};padding:16px 0;font-family:Arial,sans-serif;font-size:14px;line-height:1.6"><b>Celebrate Creativity</b><br/><span style="color:#555">Highlight student ideas and creative projects.</span></div>
   <div style="border-top:1px solid ${C.line};padding:16px 0;font-family:Arial,sans-serif;font-size:14px;line-height:1.6"><b>Explore Practical Learning</b><br/><span style="color:#555">Connect knowledge with real-world experiences.</span></div>
   <div style="border-top:1px solid ${C.line};padding:16px 0;font-family:Arial,sans-serif;font-size:14px;line-height:1.6"><b>Share Student Voices</b><br/><span style="color:#555">Present student experiences and perspectives.</span></div>
   <div style="border-top:1px solid ${C.line};border-bottom:1px solid ${C.line};padding:16px 0;font-family:Arial,sans-serif;font-size:14px;line-height:1.6"><b>Connect with Audiences</b><br/><span style="color:#555">Bring stories beyond the classroom.</span></div>`,
  h2('Meet Our Team'),
  placeholder('Feature Writer / Opinion Writer / Video Producer / Website Designer / Editor & Researcher'),
  h2('Our Editorial Principles'),
  body('We aim to report accurately, distinguish opinion from factual reporting and respect privacy and creative ownership.'),
  h2('Get in Touch'),
  body('Group contact email: To be added.')
];

export const ARTICLES = {
  Feature: { bg: C.paper, grid: articleGrid(featureItems.length), items: featureItems },
  Opinion: { bg: C.paper, grid: articleGrid(opinionItems.length), items: opinionItems },
  Video: { bg: C.paper, grid: articleGrid(videoItems.length), items: videoItems },
  About: { bg: C.paper, grid: articleGrid(aboutItems.length), items: aboutItems }
};

