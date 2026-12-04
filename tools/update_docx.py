# -*- coding: utf-8 -*-
"""按事实修正《快传-作品创作说明.docx》的四格内容，保留原格式。"""
import copy
from docx import Document

PATH = r"C:\Users\覃庆培\Desktop\快传-作品创作说明.docx"

INTRO = [
    "快传是一个微信小程序，用来在手机上操作电脑上的 AI 智能体和命令行终端。",
    "它要解决的问题很具体：AI 编程工具（Claude Code、Codex、DeepSeek Harness 等）要在电脑上运行，任务一跑就是几十分钟到几小时。人一旦离开电脑，就不知道它有没有跑完、是不是卡在等待确认，也来不及处理。",
    "快传的做法是：一个微信小程序 + 一个单文件 exe（454,656 字节，约 444 KB）。手机端不用装 App，微信里打开即可；电脑端要下载一次，但不需要安装、也不需要任何运行时（.NET / Node / Python 都不用）。终端默认用 Git Bash，没装时自动退回系统自带的 CMD 或 PowerShell。",
    "数据上照实说：同一 WiFi 下手机直连电脑，内容只在这两端的局域网里走；异地时才经我们自己的云端中继，中继只转发、不落库、不留历史。端到端加密和专用隧道还没有做，这是下一步要补的第一件事。",
]

PROCESS = [
    "1. 发现问题",
    "我们三人都是学生，经常在课间、通勤路上想起来“早上让电脑跑的代码不知道结果怎样”。装远程桌面软件，一来要装东西，二来要花钱，三来把整个屏幕传出去，心里不踏实。",
    "2. 分析问题",
    "我们列出三条判断标准：手机端不用装 App、电脑端不用装运行环境、不订阅也不把内容存在云端。按这三条筛选，现成的远程桌面方案全部出局——它的思路是“把整个屏幕搬过去”，而我们真正需要的只是“一条指令过去、结果回来”。",
    "3. 问题调研",
    "我们实测了几条通道：教育版小程序实测免服务器域名校验，可以直接请求公网地址；云开发的云函数单次 3 秒超时、按调用次数计费，开发期一个月账单就到 171.60 元，不适合做长连接通道；同一 WiFi 下手机可以直连电脑内网 IP，延迟最低，也不产生任何云端费用。结论是：局域网直连为默认，云托管中继作为跨网络补充。",
    "4. 小组讨论",
    "三个人一起讨论方案，另两位同学提了修改意见，指导教师让我们自己把意见捋清后再做决定。实际开发由其中一人承担，另两位参与了方案讨论与意见反馈。技术上卡得最久的是终端画面：我们原本以为 ConPTY 的输出在小程序端无法实时渲染，一度改成“命令执行与画面渲染分离”。后来定位到真正原因是子进程继承了被重定向的标准句柄、一绑上伪终端就退出；把三个标准句柄显式设成 INVALID_HANDLE_VALUE 之后 ConPTY 恢复正常，才做成真正的实时终端。",
    "5. 解决问题方案",
    "最终架构：手机小程序 ⇄（同一 WiFi 走局域网 SSE；异地走云托管中继）⇄ kuaichuan.exe ⇄ 智能体或终端。电脑端做四件事：启动后自动探测本机装了哪些智能体、哪些 shell；用 ConPTY 起真终端并按帧推送整屏快照与增量；执行小程序发来的指令并把输出结构化返回；安全上做危险命令拦截，并把配置文件里的密钥自动打码。",
]

FEATURES = [
    "① 智能体对话：手机端是聊天界面（底部输入框 + 大画幅对话区 + 左侧会话列表），发一句话，电脑上对应的智能体真实执行并返回结果。已适配 Claude Code、Codex、DeepSeek Harness、Hermes、Ollama。",
    "② 多会话并行：一台电脑可同时开多个终端和多个智能体会话，互不干扰，每个会话有独立的工作目录和环境变量。",
    "③ 实时终端：不是“远程桌面截图”，是真正的伪终端——整屏快照 + SSE 增量推送，支持输入、特殊键、断线续传；shell 可在 Git Bash / CMD / PowerShell 之间切换，进选择页前会先问电脑端自动检测本机装了哪几个，没装的直接置灰。",
    "④ 电脑端网页控制台：双击 exe 后在浏览器打开本地控制台，显示配对码、运行模式、运行时长、已识别智能体列表，可直接编辑智能体配置文件（5 个白名单文件，密钥自动打码）。",
    "⑤ 安全机制：配对码 + 设备令牌双重验证；未绑定账号的电脑，除配对接口外一律拒绝；配置文件读取时敏感字段打码、写回时还原，明文密钥不出本机。传输上照实说：异地走 HTTPS、中继只转发不落库，局域网是明文 HTTP（依赖对所在网络的信任），端到端加密与专用隧道尚未实现，已列为下一步。",
]

FUTURE = [
    "近期（3 个月内）：给局域网和云端都补上端到端加密与专用隧道，把现在的“信任网络”假设补成真正的加密通道；把云端长轮询换成 WebSocket 并配置常驻实例，消掉首次请求十几秒的冷启动；增加“智能体权限请求一键批准”——现在智能体卡在“是否允许执行”时，手机上只能看到卡住，不能直接批。",
    "中期：以适配器方式接入更多智能体（新增一个工具只需改一个映射函数）；增加任务完成通知（订阅消息或 webhook），让用户不必反复刷新。",
    "长期：面向非程序员——让不懂命令行的人也能用自然语言驱动电脑上的 AI 干活；从手机扩展到平板、智能手表等设备。",
]

REVIEW3 = [
    "第三件：平台限制不是障碍，是约束条件。",
    "教育版小程序没有“服务器域名”配置项，我们一度以为这是致命伤；后来实测发现教育版本身就免域名校验，那条担心是多余的。真正把我们逼到正确方向上的是云函数——单次 3 秒超时、按调用次数计费，账单不会说谎，于是我们把默认通道改成局域网直连：延迟更低、不花云端额度。限制帮我们排除了错误的方案。",
]


def set_cell_lines(cell, lines):
    p0 = cell.paragraphs[0]
    run0 = p0.runs[0] if p0.runs else None
    rpr = copy.deepcopy(run0._element.rPr) if (run0 is not None and run0._element.rPr is not None) else None
    ppr = copy.deepcopy(p0._p.pPr) if p0._p.pPr is not None else None
    pstyle = p0.style

    for p in list(cell.paragraphs[1:]):
        p._element.getparent().remove(p._element)
    for r in list(p0.runs)[1:]:
        r._element.getparent().remove(r._element)
    if p0.runs:
        p0.runs[0].text = lines[0]
    else:
        run = p0.add_run(lines[0])
        if rpr is not None:
            run._element.insert(0, copy.deepcopy(rpr))

    for line in lines[1:]:
        p = cell.add_paragraph(style=pstyle)
        if ppr is not None:
            p._p.insert(0, copy.deepcopy(ppr))
        r = p.add_run(line)
        if rpr is not None:
            r._element.insert(0, copy.deepcopy(rpr))


def main():
    doc = Document(PATH)
    t = doc.tables[0]
    set_cell_lines(t.rows[3].cells[1], INTRO)
    set_cell_lines(t.rows[4].cells[1], PROCESS)
    set_cell_lines(t.rows[5].cells[1], FEATURES)
    set_cell_lines(t.rows[6].cells[1], FUTURE)

    # 实践复盘的第三件在单独的单元格/段落里，按段落文本替换
    for p in doc.paragraphs:
        if p.text.strip().startswith("第三件"):
            p.runs[0].text = REVIEW3[0]
            # 找到紧随其后的那段正文
            idx = list(doc.paragraphs).index(p)
            body = doc.paragraphs[idx + 1]
            if body.runs:
                body.runs[0].text = REVIEW3[1]
                for r in list(body.runs)[1:]:
                    r.text = ""
            break

    doc.save(PATH)
    print("saved")


if __name__ == "__main__":
    main()
