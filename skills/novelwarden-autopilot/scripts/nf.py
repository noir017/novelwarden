"""Novelwarden 自动驾驶：经 drv.mjs 的状态目录操作独立版服务。

前提：drv.mjs 已在后台跑着（同一个 --state）。所有子命令只读写状态目录里的文件，
真正的收发由 drv.mjs 完成。

  python nf.py [--state DIR] status
  python nf.py send '<json>'                  # 原样发一条 InMessage
  python nf.py answer [proceed|skip]          # 回答全部未决的弹窗 / 权限卡片
  python nf.py next                           # 按一下主按钮（发 pipeline.next 那一步）
  python nf.py idea "一句话" [--chapters 100] [--words 3000]
  python nf.py settings                       # 工程页「补齐架构」：全书走向 / 角色图谱 / 设定清单
  python nf.py outline                        # 情节大纲一段段续写，直到覆盖全书
  python nf.py plots [--from 1] [--to N]      # 工程页「批量拆细纲」
  python nf.py write [--to N] [--review]      # 批量写章（写完即同步），停了就补、接着下一批
  python nf.py wait                           # 等工程页的长任务跑完
"""
import argparse, json, os, re, sys, time

STATE = None
MODEL = None


def P(f):
    return os.path.join(STATE, f)


def load(f, dflt=None):
    try:
        with open(P(f), encoding='utf8') as fh:
            return json.load(fh)
    except Exception:
        return dflt


def send(m):
    with open(P('cmd.jsonl'), 'a', encoding='utf8') as fh:
        fh.write(json.dumps(m, ensure_ascii=False) + '\n')


def say(*a):
    print(time.strftime('%X'), *a, flush=True)


def project_root():
    ws = load('last-workspaces.json') or {}
    root = ws.get('currentId')
    if not root:
        sys.exit('服务里没有打开的工程：先在网页里打开文件夹，或 send {"type":"openFolder","path":"..."}')
    return root


META_DIRS = ('.novelwarden', '.novelforge', '.novel')


def meta_dir(root):
    """新工程用 .novelwarden/；旧工程的 .novelforge/、更早的 .novel/ 继续认。"""
    for name in META_DIRS:
        p = os.path.join(root, name)
        if os.path.isdir(p):
            return p
    return os.path.join(root, '.novelwarden')


def nf(*parts):
    return os.path.join(meta_dir(project_root()), *parts)


def config_path():
    """全局配置：新装 ~/.novelwarden/，旧机器 ~/.novelforge/ 继续 fallback。"""
    for p in (os.path.expanduser('~/.novelwarden/config.json'), os.path.expanduser('~/.novelforge/config.json')):
        if os.path.isfile(p):
            return p
    return os.path.expanduser('~/.novelwarden/config.json')


def book_config():
    """config.md 的 frontmatter：totalChapters / wordsPerChapter。"""
    try:
        text = open(nf('config.md'), encoding='utf8').read()
    except OSError:
        return {}
    m = re.match(r'---\n(.*?)\n---', text, re.S)
    out = {}
    for line in (m.group(1).splitlines() if m else []):
        k, _, v = line.partition(':')
        if v.strip().isdigit():
            out[k.strip()] = int(v.strip())
    return out


def chapters_dir():
    # 章节根默认 chapters/；设置里改过的话以 ~/.novelwarden/config.json 的 chaptersDir 为准。
    cfg = {}
    try:
        cfg = json.load(open(config_path(), encoding='utf8'))
    except Exception:
        pass
    return os.path.join(project_root(), cfg.get('chaptersDir') or 'chapters')


def numbered_files(root, pattern):
    """`root` 下各级子目录里文件名匹配 `pattern` 的文件，按章号再按路径排，给出相对 `root` 的路径（正斜杠）。
    分卷的书章节在卷目录里，细纲镜像正文的相对路径也在同名的卷目录里。"""
    out = []
    for cur, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for name in files:
            if re.match(pattern, name):
                out.append(os.path.relpath(os.path.join(cur, name), root).replace('\\', '/'))
    return sorted(out, key=lambda r: (int(re.match(r'\d+', os.path.basename(r)).group()), r))


def chapter_files():
    d = chapters_dir()
    return numbered_files(d, r'\d+') if os.path.isdir(d) else []


def chapter_no(rel):
    return int(re.match(r'\d+', os.path.basename(rel)).group())


def next_chapter_no():
    nos = {chapter_no(f) for f in chapter_files()}
    n = 1
    while n in nos:
        n += 1
    return n


def plot_files():
    """细纲：`summaries/` 下各级子目录里数字开头的 .md，一章一份（根下的 `global.md` 是全书摘要，不算）。"""
    d = nf('summaries')
    return numbered_files(d, r'\d+.*\.md$') if os.path.isdir(d) else []


def plot_of(chapter_file):
    """这一章的细纲：镜像正文在章节根下的相对路径，扩展名换成 .md（`第一卷/003-深处.txt` → `第一卷/003-深处.md`）。
    还没有就是 None。"""
    rel = os.path.splitext(chapter_file)[0] + '.md'
    return rel if os.path.isfile(nf('summaries', rel)) else None


def finalized(chapter_file):
    """这一章同步过没有：它镜像的那份细纲的 frontmatter 里记了 `sourceHash`（同步时记的正文指纹）。
    细纲拆好之后文件就在，不能拿「文件在不在」判断。这里也不核对正文后来改没改——那要复刻
    服务端的 contentHash；批量写章停下来的那几章都是从没同步过的，这一条就够用。"""
    plot = plot_of(chapter_file)
    if not plot:
        return False
    head = open(nf('summaries', plot), encoding='utf8', errors='replace').read(2000)
    m = re.match(r'^---\n(.*?)\n---', head, re.S)
    return bool(m and re.search(r'^sourceHash:\s*\S', m.group(1), re.M))


def outline_coverage():
    """情节大纲覆盖到第几章。磁盘上没有 outline.md：大纲是各章细纲「梗概」的汇总，覆盖到的就是梗概非空的最大章号。"""
    best = 0
    for dirpath, _, files in os.walk(nf('summaries')):
        for name in files:
            m = re.match(r'^(\d{1,5})[-_.\s]*.*\.(md|markdown)$', name, re.I)
            if not m or int(m.group(1)) <= best:
                continue
            text = open(os.path.join(dirpath, name), encoding='utf8', errors='replace').read()
            body = re.search(r'^#{2,3}\s*梗概\s*\n(.*?)(?=^#{1,3}\s|\Z)', text, re.M | re.S)
            synopsis = body.group(1).strip() if body else ''
            if synopsis and synopsis not in ('（待补充）', '(待补充)'):
                best = int(m.group(1))
    return best


def char_count(path):
    text = open(path, encoding='utf8', errors='replace').read()
    text = re.sub(r'^---\n.*?\n---\n', '', text, flags=re.S)
    return len(re.sub(r'\s', '', text))


# ---- 等待与回答 ----

def answer_all(verdict='proceed', log_only_types=()):
    """回答全部未决：gate→verdict；confirm→第一颗按钮（skip 时取消；模型与详细度照缺省）；pick→第一项；input→取消。"""
    n = 0
    for p in load('pending.json', []):
        brief = (p.get('message') or '') + ' ' + (p.get('detail') or p.get('value') or '')
        say('answer', p['type'], p.get('title'), '|', brief.replace('\n', ' ')[:300])
        if p['type'] == 'gate':
            send({'type': 'gateResult', 'requestId': p['requestId'], 'verdict': verdict})
        elif p['kind'] == 'confirm':
            first = (p.get('actions') or ['确定'])[0]
            send({'type': 'promptResult', 'requestId': p['requestId'], **({'value': first} if verdict == 'proceed' else {})})
        elif p['kind'] == 'pick' and verdict == 'proceed':
            send({'type': 'promptResult', 'requestId': p['requestId'], 'value': (p.get('options') or [''])[0]})
        elif p['kind'] == 'merge' and verdict == 'proceed':
            # 合并视图（覆盖审阅、删修饰的逐段对照）：原样采用新版。
            send({'type': 'promptResult', 'requestId': p['requestId'], 'value': json.dumps({'verdict': 'apply'})})
        else:
            send({'type': 'promptResult', 'requestId': p['requestId']})
        n += 1
        time.sleep(1.5)
    return n


def wait_pending(timeout=900):
    """发了一次对话页生成之后，等那张「写入」卡片出来。卡片出不来（生成失败）就在 busy 落回 false 后返回。"""
    t0 = time.time()
    time.sleep(5)
    while time.time() - t0 < timeout:
        if load('pending.json', []):
            return True
        if load('busy.json') is False and time.time() - t0 > 15:
            time.sleep(3)
            return bool(load('pending.json', []))
        time.sleep(3)
    return False


def wait_tasks(auto=True, idle_rounds=3):
    """等工程页长任务跑完；途中的弹窗自动答「继续」。"""
    idle = 0
    while idle < idle_rounds:
        if auto:
            answer_all()
        if load('tasks.json', []):
            t = load('tasks.json')[0]
            idle = 0
            sys.stdout.write(f"\r  {t.get('title')} {t.get('current')}/{t.get('total')} {t.get('message','')[:60]}   ")
            sys.stdout.flush()
            time.sleep(10)
        else:
            idle += 1
            time.sleep(4)
    print()


def select_model():
    if MODEL:
        send({'type': 'selectModel', 'ref': MODEL})
        time.sleep(1.5)


def chat_generate(payload, verdict='proceed'):
    """对话页的一次单步生成：发出去、等卡片、点写入。返回是否写入了。"""
    send({'type': 'switchTab', 'tab': 'chat'})
    send({'type': 'send', 'payload': {'text': '', 'attachments': [], 'excludedIds': [], **payload}})
    if not wait_pending():
        say('没等到写入卡片（生成失败？看 log.txt）')
        return False
    answer_all(verdict)
    time.sleep(4)
    return True


# ---- 子命令 ----

def cmd_status(a):
    ws = load('last-workspaces.json') or {}
    st = (load('last-settings.json') or {}).get('settings')
    if not st:
        # 服务只在切到设置页时推 settings；没推过就直接读全局配置（不碰 secrets.json）。
        try:
            st = json.load(open(config_path(), encoding='utf8'))
        except Exception:
            st = {}
    nxt = (load('last-pipeline.json') or {}).get('next')
    print('工程    ', ws.get('currentId'))
    print('默认模型', st.get('model'), '| 模型池', st.get('models'), '| 分档', st.get('tierModels'))
    print('下一步  ', nxt and nxt.get('label'))
    print('长任务  ', [(t['title'], t.get('message')) for t in load('tasks.json', [])])
    print('未决    ', [(p['type'], p.get('title')) for p in load('pending.json', [])])
    if ws.get('currentId'):
        cfg = book_config()
        fs = chapter_files()
        print('全书    ', cfg, '大纲覆盖到第', outline_coverage(), '章')
        print('细纲    ', len(plot_files()), '份')
        print('正文    ', len(fs), '章；未同步', [f for f in fs if not finalized(f)][:20])


def cmd_send(a):
    send(json.loads(a.json))


def cmd_answer(a):
    print('answered', answer_all(a.verdict))


def cmd_next(a):
    s = (load('last-pipeline.json') or {}).get('next')
    if not s:
        sys.exit('没有下一步')
    if s.get('form') == 'idea':
        sys.exit('下一步是「从一句话生成小说配置」：用 idea 子命令')
    if s.get('projectAction'):
        send({'type': 'projectAction', 'action': s['projectAction'], 'relPath': (s.get('target') or {}).get('plotRelPath')})
    else:
        send({'type': 'send', 'payload': {'text': '', 'stage': s['stage'], 'capability': s['capability'], 'target': s.get('target'),
              'targetNo': s.get('no') or (s.get('range') or {}).get('from') or 1, 'range': s.get('range'),
              'writeMode': s.get('writeMode'), 'attachments': [], 'excludedIds': []}})
    say('pressed:', s['label'])


def cmd_idea(a):
    select_model()
    ok = chat_generate({'text': a.text, 'stage': 'setting', 'capability': 'generate',
                        'target': {'kind': 'setting', 'doc': 'config'}, 'targetNo': 1,
                        'setup': {'totalChapters': a.chapters, 'wordsPerChapter': a.words}})
    say('小说配置', '已写入' if ok else '未写入')


def cmd_settings(a):
    select_model()
    send({'type': 'switchTab', 'tab': 'project'})
    send({'type': 'projectAction', 'action': 'completeSettings'})
    time.sleep(5)
    wait_tasks()
    say('补齐架构完成；角色卡：', os.listdir(nf('characters')))


def cmd_outline(a):
    select_model()
    total = book_config().get('totalChapters') or sys.exit('config.md 里没有 totalChapters')
    while True:
        cov = outline_coverage()
        if cov >= total:
            say('情节大纲已覆盖到第', cov, '章')
            return
        lo, hi = cov + 1, min(cov + a.batch, total)
        say('生成情节大纲', lo, '-', hi)
        if not chat_generate({'stage': 'outline', 'capability': 'generate', 'target': {'kind': 'outline'},
                              'targetNo': lo, 'range': {'from': lo, 'to': hi}}):
            sys.exit('大纲这一段没写进去，停下')
        if outline_coverage() <= cov:
            sys.exit(f'写入之后覆盖没往前走（还是第 {cov} 章），停下看工程页的情节大纲')


def cmd_plots(a):
    select_model()
    total = a.to or book_config().get('totalChapters') or outline_coverage()
    send({'type': 'switchTab', 'tab': 'project'})
    # call：弹窗已经问过（模型按分档、详细度照设置），后端不再弹确认框。
    send({'type': 'projectAction', 'action': 'generatePlots', 'range': {'from': a.from_, 'to': total}, 'call': {}})
    time.sleep(5)
    wait_tasks()
    say('细纲', len(plot_files()), '份')


def cmd_write(a):
    """批量写章的外层循环。批量一次最多 10 章，并且会在三种情况下停：人物提前登场、没写够八成、重演。
    停下的那一章已经落盘但没同步——这里先补（字数不够就「接着写」一次），再同步，再起下一批。"""
    select_model()
    cfg = book_config()
    total = a.to or cfg.get('totalChapters') or sys.exit('config.md 里没有 totalChapters')
    floor = int((cfg.get('wordsPerChapter') or 3000) * 0.8)
    tried = set()
    send({'type': 'switchTab', 'tab': 'project'})
    while True:
        answer_all()
        if load('tasks.json', []):
            wait_tasks()
            continue
        unfin = [f for f in chapter_files() if not finalized(f)]
        if unfin:
            f = unfin[0]
            wc = char_count(os.path.join(chapters_dir(), f))
            if wc < floor and f not in tried:
                tried.add(f)
                plot = plot_of(f)
                say('接着写', f, wc, '字')
                if plot:
                    plot_rel = os.path.relpath(os.path.join(meta_dir(project_root()), 'summaries', plot), project_root()).replace('\\', '/')
                    send({'type': 'chapterAction', 'plotRelPath': plot_rel, 'action': 'continue'})
                    if wait_pending():
                        answer_all()
                        time.sleep(4)
                send({'type': 'switchTab', 'tab': 'project'})
                continue
            say('同步', f, wc, '字')
            send({'type': 'projectAction', 'action': 'finalizeChapter', 'relPath': os.path.relpath(os.path.join(chapters_dir(), f), project_root()).replace('\\', '/')})
            time.sleep(8)
            wait_tasks()
            if not finalized(f):
                time.sleep(15)
                if not finalized(f):
                    sys.exit(f'{f} 同步没成，停下看 log.txt')
            continue
        n = next_chapter_no()
        if n > total:
            say('全部', total, '章已写完并同步')
            return
        hi = min(n + 9, total)
        say('批量写章', n, '-', hi)
        send({'type': 'projectAction', 'action': 'writeManuscripts', 'range': {'from': n, 'to': hi},
              'call': {}, 'mode': 'finalize', 'review': bool(a.review)})
        time.sleep(10)
        wait_tasks()
        if next_chapter_no() == n and not [f for f in chapter_files() if not finalized(f)]:
            sys.exit(f'第 {n} 章这一批什么都没写出来，停下看 log.txt')


def cmd_wait(a):
    wait_tasks()


def main():
    global STATE, MODEL
    ap = argparse.ArgumentParser()
    ap.add_argument('--state', default=os.environ.get('NF_STATE', os.path.join(os.getcwd(), 'nf-state')))
    ap.add_argument('--model', default=os.environ.get('NF_MODEL'), help='每个阶段开始前 selectModel 一次')
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('status')
    s = sub.add_parser('send'); s.add_argument('json')
    s = sub.add_parser('answer'); s.add_argument('verdict', nargs='?', default='proceed', choices=['proceed', 'skip'])
    sub.add_parser('next')
    s = sub.add_parser('idea'); s.add_argument('text'); s.add_argument('--chapters', type=int, default=100); s.add_argument('--words', type=int, default=3000)
    sub.add_parser('settings')
    s = sub.add_parser('outline'); s.add_argument('--batch', type=int, default=20)
    s = sub.add_parser('plots'); s.add_argument('--from', dest='from_', type=int, default=1); s.add_argument('--to', type=int)
    s = sub.add_parser('write'); s.add_argument('--to', type=int); s.add_argument('--review', action='store_true')
    sub.add_parser('wait')
    a = ap.parse_args()
    STATE = os.path.abspath(a.state)
    MODEL = a.model
    if not os.path.exists(P('pending.json')):
        sys.exit(f'{STATE} 里没有 drv.mjs 的状态：先在后台跑 node drv.mjs --state {STATE}')
    globals()['cmd_' + a.cmd](a)


if __name__ == '__main__':
    main()
