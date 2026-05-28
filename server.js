const express = require('express');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { randomUUID } = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const ENV_API_KEY = process.env.API_KEY || '';
const DATA_DIR = path.join(__dirname, 'data');

// ─── 数据目录 ───
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJSON(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf-8'));
  } catch { return null; }
}

function writeJSON(name, data) {
  fs.writeFileSync(path.join(DATA_DIR, name), JSON.stringify(data, null, 2), 'utf-8');
}

// ─── 中间件 ───
app.use(express.json());
app.use(express.static(path.join(__dirname, 'src')));

// ─── 构建系统提示词 ───
function buildSystemPrompt(templates) {
  const templateText = (templates && templates.length > 0)
    ? templates.map(t => `--- 范文示例 ---\n${t.content}`).join('\n\n')
    : '';

  return `你是一名专业的篮球教练，正在为"炮弹虎体育"的学员撰写课后点评。

你的写作要求：
1. 语气亲切、有鼓励性，体现教练的细心观察
2. 适当使用 emoji（🏀🔥💪⭐👏✅🎯）增强亲和力
3. 语言简洁有温度，避免过于官方的措辞
4. 既有表扬也要委婉指出改进方向
5. 名字前加「🏃」学员前缀

${templateText ? `请参考以下范文风格（这是教练之前写的优秀点评，学习其语气和风格）：\n${templateText}` : ''}`;
}

// ─── Claude API 调用 ───
function callClaudeAPI(apiKey, messages, templates) {
  return new Promise((resolve, reject) => {
    const systemPrompt = buildSystemPrompt(templates);
    const body = JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 3000,
      system: systemPrompt,
      messages,
    });

    const options = {
      hostname: 'api.anthropic.com',
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode === 200) {
          try {
            const json = JSON.parse(data);
            resolve(json.content[0].text);
          } catch (e) {
            reject(new Error('解析响应失败: ' + e.message));
          }
        } else {
          reject(new Error(`API 请求失败 (${res.statusCode}): ${data}`));
        }
      });
    });

    req.on('error', (e) => reject(new Error('网络错误: ' + e.message)));
    req.write(body);
    req.end();
  });
}

// ─── DeepSeek API 调用（OpenAI 兼容格式） ───
function callDeepSeekAPI(apiKey, messages, templates) {
  return new Promise((resolve, reject) => {
    const systemPrompt = buildSystemPrompt(templates);
    const msgs = [{ role: 'system', content: systemPrompt }, ...messages];

    const body = JSON.stringify({
      model: 'deepseek-chat',
      max_tokens: 3000,
      messages: msgs,
    });

    const options = {
      hostname: 'api.deepseek.com',
      path: '/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode === 200) {
          try {
            const json = JSON.parse(data);
            resolve(json.choices[0].message.content);
          } catch (e) {
            reject(new Error('解析响应失败: ' + e.message));
          }
        } else {
          reject(new Error(`API 请求失败 (${res.statusCode}): ${data}`));
        }
      });
    });

    req.on('error', (e) => reject(new Error('网络错误: ' + e.message)));
    req.write(body);
    req.end();
  });
}

// ─── 统一的 AI 调用入口 ───
function callAI(apiKey, messages, templates, provider) {
  if (provider === 'deepseek') {
    return callDeepSeekAPI(apiKey, messages, templates);
  }
  return callClaudeAPI(apiKey, messages, templates);
}

// ─── API: 生成晋级班点评 ───
app.post('/api/generate/jj', async (req, res) => {
  try {
    const { keywords, apiKey } = req.body;
    if (!keywords) return res.status(400).json({ error: '请输入训练关键词' });

    const templates = readJSON('templates.json') || [];
    const settings = readJSON('settings.json') || {};
    const key = apiKey || settings.apiKey || ENV_API_KEY;
    if (!key) return res.status(400).json({ error: '请先配置 API 密钥' });

    const provider = settings.provider || 'claude';
    const text = await callAI(key, [
      { role: 'user', content: `今天"炮弹虎体育"晋级班的训练内容如下：
训练关键词：${keywords}

请根据以上关键词，写一段发给家长群的课后统一点评。
要求：
- 字数：100-300 字
- 语气亲切自然，使用家长看得懂的语言
- 总结今天训练内容 + 学员整体表现 + 鼓励话语
- 适当加入 emoji，排版清晰` }
    ], templates, provider);

    res.json({ text });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── API: 生成竞赛班单个学员反馈 ───
app.post('/api/generate/js-one', async (req, res) => {
  try {
    const { training, studentName, keywords, apiKey } = req.body;
    if (!training || !studentName || !keywords) {
      return res.status(400).json({ error: '请填写完整信息' });
    }

    const templates = readJSON('templates.json') || [];
    const settings = readJSON('settings.json') || {};
    const key = apiKey || settings.apiKey || ENV_API_KEY;
    if (!key) return res.status(400).json({ error: '请先配置 API 密钥' });

    const provider = settings.provider || 'claude';
    const text = await callAI(key, [
      { role: 'user', content: `今天"炮弹虎体育"竞赛班的训练内容：
${training}

请为以下学员写一段个性化的一对一课后反馈：

学员：${studentName}
表现关键词：${keywords}

要求：
- 字数：50-100 字
- 先写学员的亮点/进步，再委婉指出可改进的地方
- 语气亲切有鼓励性
- 适当加入 emoji
- 开头带上学员名字` }
    ], templates, provider);

    res.json({ text });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── API: 生成竞赛班全部反馈 ───
app.post('/api/generate/js-all', async (req, res) => {
  try {
    const { training, feedbacks, apiKey } = req.body;
    if (!training || !feedbacks || feedbacks.length === 0) {
      return res.status(400).json({ error: '请填写完整信息' });
    }

    const templates = readJSON('templates.json') || [];
    const settings = readJSON('settings.json') || {};
    const key = apiKey || settings.apiKey;
    if (!key) return res.status(400).json({ error: '请先配置 API 密钥' });

    const feedbackList = feedbacks
      .map(f => `学员：${f.name}\n表现关键词：${f.keywords}`)
      .join('\n\n');

    const provider = settings.provider || 'claude';
    const text = await callAI(key, [
      { role: 'user', content: `今天"炮弹虎体育"竞赛班的训练内容：
${training}

${feedbackList}

请按以下结构输出：

【训练总结】
先写一段 80-120 字的训练总结（整体表现、训练重点、鼓励话语），加上 emoji。

【学员一对一反馈】
逐一写出每个学员的个性化反馈（50-80 字/人），要求：
- 每人一段，开头写「🏃 学员名字」
- 先亮点/进步，后改进方向
- 语气亲切有鼓励性
- 加入 emoji` }
    ], templates, provider);

    res.json({ text });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── API: 生成竞赛班班级总结 ───
app.post('/api/generate/js-summary', async (req, res) => {
  try {
    const { keywords, apiKey } = req.body;
    if (!keywords) return res.status(400).json({ error: '请输入总结关键词' });

    const templates = readJSON('templates.json') || [];
    const settings = readJSON('settings.json') || {};
    const key = apiKey || settings.apiKey;
    const provider = settings.provider || 'claude';
    if (!key) return res.status(400).json({ error: '请先配置 API 密钥' });

    const text = await callAI(key, [
      { role: 'user', content: `今天"炮弹虎体育"竞赛班的训练内容如下：
训练关键词：${keywords}

请根据以上关键词，写一段发给家长群的课后统一点评。
要求：
- 字数：100-300 字
- 语气亲切自然，使用家长看得懂的语言
- 总结今天训练内容 + 竞赛班学员整体表现 + 鼓励话语
- 适当加入 emoji，排版清晰` }
    ], templates, provider);

    res.json({ text });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── API: 学员管理 ───
app.get('/api/students', (req, res) => {
  res.json(readJSON('students.json') || []);
});

app.post('/api/students', (req, res) => {
  const { name, names } = req.body;
  let students = readJSON('students.json') || [];

  if (names && Array.isArray(names)) {
    for (const n of names) {
      if (n.trim()) students.push({ id: randomUUID(), name: n.trim() });
    }
  } else if (name && name.trim()) {
    students.push({ id: randomUUID(), name: name.trim() });
  }

  writeJSON('students.json', students);
  res.json(students);
});

app.delete('/api/students/:id', (req, res) => {
  let students = readJSON('students.json') || [];
  students = students.filter(s => s.id !== req.params.id);
  writeJSON('students.json', students);
  res.json(students);
});

// ─── API: 范文管理 ───
app.get('/api/templates', (req, res) => {
  res.json(readJSON('templates.json') || []);
});

app.post('/api/templates', (req, res) => {
  const { content } = req.body;
  if (!content || !content.trim()) return res.status(400).json({ error: '请输入范文内容' });

  let templates = readJSON('templates.json') || [];
  templates.push({ id: randomUUID(), content: content.trim() });
  writeJSON('templates.json', templates);
  res.json(templates);
});

app.delete('/api/templates/:id', (req, res) => {
  let templates = readJSON('templates.json') || [];
  templates = templates.filter(t => t.id !== req.params.id);
  writeJSON('templates.json', templates);
  res.json(templates);
});

// ─── API: 设置 ───
app.get('/api/settings', (req, res) => {
  res.json(readJSON('settings.json') || {});
});

app.post('/api/settings', (req, res) => {
  const settings = readJSON('settings.json') || {};
  Object.assign(settings, req.body);
  writeJSON('settings.json', settings);
  res.json({ ok: true });
});

// ─── 启动 ───
app.listen(PORT, () => {
  console.log('🏀 炮弹虎体育 · 课后点评工具');
  console.log(`   启动成功 → http://localhost:${PORT}`);
  console.log(`   按 Ctrl+C 停止服务`);
});
