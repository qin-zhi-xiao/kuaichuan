# -*- coding: utf-8 -*-
"""按官方模板（附件2 的 附件2-2 表格）填入快传的作品创作说明。

模板真相（实测 附件2.docx tables[1]，13 行）：
  r0 项目名称 (2列)   r1 项目成员 (2列)   r2 指导教师 (2列)   r3 项目简介 (2列)
  r4 (简介整体项目)      —— 跨列合并 1 个 cell
  r5 项目探究过程        —— 跨列合并 1 个 cell
  r6 (请详述发现问题…)   —— 跨列合并 1 个 cell
  r7 核心功能说明        —— 跨列合并 1 个 cell
  r8 (以图文结合…)       —— 跨列合并 1 个 cell
  r9 未来展望            —— 跨列合并 1 个 cell
  r10 (请说明…)          —— 跨列合并 1 个 cell
  r11 实践复盘           —— 跨列合并 1 个 cell
  r12 (通过复盘思考…)    —— 跨列合并 1 个 cell

做法：把 r4–r12 的合并拆开（删掉 gridSpan），变成「标题格 + 正文格」两列，
然后从后往前删掉原来的「标题行」（r5/r7/r9/r11）与「提示行」（r4/r6/r8/r10/r12）里的提示文字，
让正文落在保留行里。
"""
import copy
from docx import Document
from docx.shared import Pt
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

SRC = r"C:\Users\覃庆培\AppData\Local\Temp\kc-notice\附件2.docx"
OUT = r"C:\Users\覃庆培\Documents\SCP_欧米茄协议\工作区\快传\docs\快传-作品创作说明.docx"

d = Document(SRC)
body = d.element.body
keep = d.tables[1]._tbl
for child in list(body):
    if child is not keep:
        body.remove(child)
body.append(keep)

tbl = d.tables[0]


def unmerge_row(tr):
    """把一行里每个 tc 的 gridSpan 去掉；返回该行的 tc 列表。"""
    tcs = tr.findall(qn("w:tc"))
    for tc in tcs:
        for gs in tc.findall(qn("w:tcPr") + "/" + qn("w:gridSpan")):
            gs.getparent().remove(gs)
    return tcs


def clone_tc(template_tc, text="", size=10.5):
    """按既有 tc 复制出一个新单元格，写文本。"""
    tc = copy.deepcopy(template_tc)
    # 清空段落
    for p in tc.findall(qn("w:p")):
        tc.remove(p)
    p = OxmlElement("w:p")
    tc.append(p)
    from docx.text.paragraph import Paragraph
    para = Paragraph(p, None)
    lines = text.split("\n")
    for i, line in enumerate(lines):
        target = para if i == 0 else tc_para_new(tc, para)
        run = target.add_run(line)
        run.font.size = Pt(size)
        run.font.name = "宋体"
        run._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
        pf = target.paragraph_format
        pf.space_before = Pt(0)
        pf.space_after = Pt(2)
        pf.line_spacing = 1.5
    return tc


def tc_para_new(tc, prev_para):
    from docx.text.paragraph import Paragraph
    p = OxmlElement("w:p")
    prev_para._element.addnext(p)
    return Paragraph(p, None)


def write_tc(tc, text, size=10.5):
    """往已有 tc 里写文本（保留第一个段落）。"""
    from docx.text.paragraph import Paragraph
    tcPr = tc.find(qn("w:tcPr"))
    paras = tc.findall(qn("w:p"))
    for p in paras[1:]:
        tc.remove(p)
    if not paras:
        p = OxmlElement("w:p")
        tc.append(p)
        paras = [p]
    p0 = paras[0]
    for r in p0.findall(qn("w:r")):
        p0.remove(r)
    first = Paragraph(p0, None)
    cur = first
    for i, line in enumerate(text.split("\n")):
        if i > 0:
            np = OxmlElement("w:p")
            cur._element.addnext(np)
            cur = Paragraph(np, None)
        run = cur.add_run(line)
        run.font.size = Pt(size)
        run.font.name = "宋体"
        run._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
        pf = cur.paragraph_format
        pf.space_before = Pt(0)
        pf.space_after = Pt(2)
        pf.line_spacing = 1.5


BODY = {
    0: ("项目名称", "快传 —— 用微信小程序远程接管电脑上的智能体与终端"),
    1: ("项目成员", "（待填：3 人姓名）"),
    2: ("指导教师", "罗小玲"),
    3: (
        "项目简介",
        "快传是一个微信小程序，用来在手机上操作电脑上的 AI 智能体和命令行终端。\n"
        "它要解决的问题很具体：AI 编程工具（Claude Code、Codex、DeepSeek Harness 等）"
        "要在电脑上运行，任务一跑就是几十分钟到几小时。人一旦离开电脑，就不知道它有没有跑完、"
        "是不是卡在等待确认，也来不及处理。\n"
        "快传的做法是：一个微信小程序 + 一个单文件 exe。小程序不用安装，微信里就能打开；"
        "电脑端双击即用（439 KB，不依赖任何运行时）；代码和对话内容始终留在自己的电脑上，"
        "不需要上传屏幕，也不经过第三方。",
    ),
}

EXTRA = [
    (
        "项目探究过程",
        "1. 发现问题\n"
        "我们三人都是学生，经常在课间、通勤路上想起来“早上让电脑跑的代码不知道结果怎样”。"
        "装远程桌面软件，一来要装东西，二来要花钱，三来把整个屏幕传出去，心里不踏实。\n"
        "2. 分析问题\n"
        "我们列出三条判断标准，任何方案必须同时满足：零安装、零订阅、数据主权。"
        "按这三条筛选，市面上的现成方案全部出局。远程桌面的思路是“把整个屏幕搬过去”，"
        "但我们真正需要的只是“一条指令过去、结果回来”。\n"
        "3. 问题调研\n"
        "我们实测了不同通道：小程序 wx.request 无法访问未备案域名，因此排除公网穿透方案；"
        "云开发 wx.cloud.callFunction 可用，且自带鉴权和配额；同一 WiFi 下手机可以直连电脑内网 IP，"
        "延迟最低且零成本。结论是：局域网直连为默认，云开发中继作为跨网络补充。\n"
        "4. 小组讨论\n"
        "三个人一起讨论方案，另两位同学提了修改意见，指导教师让我们自己把意见捋清后再做决定。"
        "实际开发由其中一人承担，另两位参与了方案讨论与意见反馈。"
        "技术上争论最久的是“怎么在小程序里显示终端画面”——"
        "ConPTY 的输出流在小程序端无法实时渲染，最后改成执行与渲染分离：命令由独立管道 shell 执行，"
        "结果以文本返回，界面只负责显示。这个决定后来救了整个项目。\n"
        "5. 解决问题方案\n"
        "最终架构为：手机小程序 → 云函数中继指令 → kuaichuan.exe（电脑）→ 智能体或终端。"
        "电脑端做三件事：启动后 3 秒内自动探测本机装了哪些智能体（超时自动跳过）；"
        "执行小程序发来的指令并把输出结构化返回；保护上做危险命令拦截，并把配置文件里的密钥自动打码。",
    ),
    (
        "核心功能说明",
        "① 智能体对话：手机端是聊天界面（底部输入框 + 大画幅对话区 + 左侧会话列表），"
        "发一句话，电脑上对应的智能体真实执行并返回结果。已适配 Claude Code、Codex、"
        "DeepSeek Harness、Hermes、Ollama。\n"
        "② 多会话并行：一台电脑可同时开多个终端和多个智能体会话，互不干扰，"
        "每个会话有独立的工作目录和环境变量。\n"
        "③ 终端直连：不是“远程桌面”，而是把命令发下去、把输出拿回来；"
        "支持 Git Bash、CMD、PowerShell 三种 shell 切换。\n"
        "④ 电脑端网页控制台：双击 exe 后在浏览器打开本地控制台，显示配对码、运行模式、运行时长、"
        "已识别智能体列表，可直接编辑智能体配置文件（5 个白名单文件，密钥自动打码）。\n"
        "⑤ 安全机制：配对码 + 设备令牌双重验证；未绑定账号的电脑，除配对接口外一律拒绝；"
        "配置文件读取时敏感字段打码、写回时还原，明文密钥不出本机。",
    ),
    (
        "未来展望",
        "近期（3 个月内）：把云端轮询改为 WebSocket 长连接。当前实现用短间隔轮询探测云端指令，"
        "这是开发期为快速跑通的选择，长期会显著消耗云资源，必须改掉。"
        "并增加“智能体权限请求一键批准”：现在智能体卡在“是否允许执行”时，"
        "手机上只能看到卡住，不能直接批。\n"
        "中期：以适配器方式接入更多智能体（新增一个工具只需改一个映射函数）；"
        "增加任务完成通知（订阅消息或 webhook），让用户不必反复刷新。\n"
        "长期：面向非程序员——让不懂命令行的人也能用自然语言驱动电脑上的 AI 干活；"
        "从手机扩展到平板、智能手表等设备。",
    ),
    (
        "实践复盘",
        "第一件：先想清楚“问题是什么”，比先写代码重要。\n"
        "我们最初想做一个“手机远程控制电脑”的东西，写着写着发现那不是我们要的。"
        "真正的问题是“AI 跑完了我不知道”，而这个问题的答案不是“把屏幕搬过去”，是“把结果拿回来”。"
        "这一转念让架构简化了一大半。\n"
        "第二件：省资源和省钱是同一件事，而且我们算晚了。\n"
        "开发期我们把云端轮询设成 2 秒一次，觉得“反正只是测试”。结果这一个月云开发账单超过了套餐额度 5 倍，"
        "数据库调用累计 574 万次。事后才真正明白：短间隔轮询在计费上等于每秒一张账单。"
        "这件事教给我们：写代码之前就要算成本，不能让账单来教。\n"
        "第三件：平台限制不是障碍，是约束条件。\n"
        "小程序不能访问未备案域名，我们一开始觉得是致命伤。后来发现这个限制反而逼我们做出正确的决定——"
        "默认走局域网直连，延迟更低、零成本、数据不出门。限制帮我们排除了错误的方案。\n"
        "我们做得不够好的地方：早期过度依赖自动化“快速验证”流程，有几次把测试代码推到了线上，"
        "后来改成每次改动都在本地跑完整构建再发布。",
    ),
]

# 1) 先把 r0–r3 填好（这 4 行本来就是 2 列）
for idx, (title, text) in BODY.items():
    tcs = tbl.rows[idx]._tr.findall(qn("w:tc"))
    write_tc(tcs[0], title)
    write_tc(tcs[1], text)

# 2) r4–r12 全部拆成 2 列
rows_xml = tbl._tbl.findall(qn("w:tr"))
for i in range(4, 13):
    tr = rows_xml[i]
    tcs = unmerge_row(tr)
    base = copy.deepcopy(tcs[0])
    for r in base.findall(qn("w:p")):
        base.remove(r)
    base.append(OxmlElement("w:p"))
    tr.append(base)

# 3) 现在 r4..r12 每行 2 个 tc。把探究/功能/展望/复盘正文写到 r4/r6/r8/r10 的第 2 列，
#    标题写到第 1 列；然后删掉 r5/r7/r9/r11（原标题行）与 r12（多余提示行）。
pairs = [(4, EXTRA[0]), (6, EXTRA[1]), (8, EXTRA[2]), (10, EXTRA[3])]
for row_idx, (title, text) in pairs:
    tcs = rows_xml[row_idx].findall(qn("w:tc"))
    write_tc(tcs[0], title)
    write_tc(tcs[1], text)

# 删除：12, 11, 9, 7, 5（从后往前）
for drop in (12, 11, 9, 7, 5):
    tr = rows_xml[drop]
    tr.getparent().remove(tr)

d.save(OUT)
print("已保存:", OUT)
print("行数:", len(d.tables[0].rows))
