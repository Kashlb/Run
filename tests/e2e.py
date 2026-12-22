# Browser test with a stand-in for Supabase/CDN scripts. Run: python3 tests/e2e.py
import json, os, subprocess, tempfile, time, uuid, datetime
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = tempfile.mkdtemp()
users, rows, ids, photos, ocr_text = {}, {}, {}, {}, {'v': ''}

def picture(name, text):
    im = Image.new('RGB', (900, 700), 'white'); d = ImageDraw.Draw(im)
    f = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 36)
    d.multiline_text((40, 40), text, fill='black', font=f, spacing=18)
    path = os.path.join(OUT, name); im.save(path); return path
label = picture('label.png', 'Nutrition Facts\nServing size 1 cup (240g)\nCalories 250\nTotal Fat 8g\nTotal Carbohydrate 37g\nDietary Fiber 4g\nProtein 9g\nIngredients: whole oats, milk, salt.')
watch = picture('watch.png', 'Outdoor Walk\nWorkout Time   0:32:10\nDistance   1.52MI\nActive Calories 180CAL\nAvg. Heart Rate 112BPM')

def handle(route):
    op = route.request.url.split('/')[-1]; a = json.loads(route.request.post_data or '{}'); r = {'error': None}
    if op == 'signup':
        u = {'id': str(uuid.uuid4()), 'email': a['email'], 'user_metadata': a['options']['data']}
        users[a['email']] = (a['password'], u); r = {'user': u}
    elif op == 'signin':
        hit = users.get(a['email'])
        r = {'user': hit[1]} if hit and hit[0] == a['password'] else {'error': {'message': 'Invalid login credentials'}}
    elif op == 'db':
        uid, t = a['uid'], a['table']; store = rows if t == 'run_user_data' else ids
        row = store.get(uid)
        if a['op'] == 'select': r = {'data': row, 'error': None}
        elif a['op'] == 'insert':
            if row: r = {'data': None, 'error': {'code': '23505', 'message': 'dup'}}
            else:
                store[uid] = a['value'] if t == 'run_user_data' else {'public_id': str(100000 + len(ids) + 7)}
                r = {'data': [store[uid]], 'error': None}
        else:
            if row and row['updated_at'] == a['eq']['updated_at']: rows[uid] = a['value']; r = {'data': [1], 'error': None}
            else: r = {'data': [], 'error': None}
    elif op == 'upload': photos[a['path']] = a['size']
    elif op == 'remove': [photos.pop(p, None) for p in a['paths']]
    elif op == 'download': r = {'error': None} if a['path'] in photos else {'error': {'message': 'missing'}}
    elif op == 'ocr':
        r = {'text': subprocess.run(['tesseract', ocr_text['v'], '-'], capture_output=True, text=True).stdout}
    route.fulfill(json=r, headers={'access-control-allow-origin': '*'})

JS = 'application/javascript'
def device(browser, w, h, offline_capable=False):
    ctx = browser.new_context(viewport={'width': w, 'height': h}, accept_downloads=True, service_workers='block')
    ctx.route('https://mock.test/**', handle)
    ctx.route('**/@supabase/**', lambda r: r.fulfill(path=ROOT + '/tests/mock-supabase.js', content_type=JS))
    ctx.route('**/tesseract*', lambda r: r.fulfill(body="window.Tesseract={recognize:async()=>({data:{text:(await(await fetch('https://mock.test/ocr',{method:'POST'})).json()).text}})};", content_type=JS))
    ctx.route('**/@zxing/**', lambda r: r.fulfill(body="window.ZXing={BrowserMultiFormatReader:class{async decodeFromConstraints(c,v,cb){setTimeout(()=>cb({getText:()=>'3017620422003'}),100)}async decodeFromImageUrl(){return{getText:()=>'3017620422003'}}reset(){}}};", content_type=JS))
    ctx.route('https://world.openfoodfacts.org/**', lambda r: r.fulfill(json={'product': {'product_name': 'Test <Spread>', 'brands': 'Acme', 'ingredients_text': 'sugar, hazelnuts', 'nutriments': {'proteins_100g': 6.3, 'carbohydrates_100g': 57.5, 'fat_100g': 30.9, 'fiber_100g': 3, 'energy-kcal_100g': 539}}}, headers={'access-control-allow-origin': '*'}))
    p = ctx.new_page(); p.errors = []
    p.on('console', lambda m: m.type in ('error', 'warning') and p.errors.append(m.text))
    p.on('pageerror', lambda e: p.errors.append(str(e)))
    p.on('dialog', lambda d: d.accept())
    p.goto(BASE); return ctx, p

passed = []
def ok(cond, name):
    assert cond, name
    passed.append(name)
def act(p, a, nth=0, **data):
    sel = f'[data-action="{a}"]' + ''.join(f'[data-{k}="{v}"]' for k, v in data.items())
    p.locator(sel + ':visible').nth(nth).click()
def tab(p, t): p.click(f'.tabs [data-tab="{t}"]')
def synced(p):
    p.wait_for_timeout(700); p.wait_for_function("document.querySelector('#syncPill').textContent.includes('Synced')", timeout=8000)

server = subprocess.Popen(['python3', '-m', 'http.server', '8765', '-d', ROOT], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
BASE = 'http://localhost:8765/'
try:
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        _, a = device(b, 390, 844)
        act(a, 'auth-mode', mode='up'); a.fill('#authEmail', 'me@example.com'); a.fill('#authPassword', 'short'); a.click('#authSubmit')
        ok('at least 8' in a.inner_text('#authMessage'), 'short password rejected')
        a.fill('#authName', 'Sam'); a.fill('#authPassword', 'password123'); a.click('#authSubmit'); a.wait_for_selector('#app', state='visible'); synced(a)
        ok('Sam' in a.inner_text('#greeting'), 'register')
        for t in ['food', 'move', 'goals', 'scan', 'settings', 'home']:
            tab(a, t); ok(a.is_visible('#' + t), 'tab ' + t)
        for t, f in [('food', 'foodName'), ('move', 'actName'), ('scan', None), ('goals', 'goalName')]:
            tab(a, 'home'); a.click(f'.quick [data-tab="{t}"]'); ok(a.is_visible('#' + t), 'quick add ' + t)
        tab(a, 'home'); act(a, 'water', n='1'); act(a, 'water', n='1'); act(a, 'water', n='-1')
        ok(a.inner_text('#waterCount') == '1', 'water')
        a.select_option('#energy', 'Good'); a.select_option('#mood', 'Calm'); a.fill('#sleep', '8'); a.click('#checkinForm button')
        ok('8.0' in a.inner_text('#summary') and 'Calm' in a.inner_text('#summary'), 'check-in and summary')
        act(a, 'week', n='-1'); ok('8.0' not in a.inner_text('#summary'), 'previous week'); act(a, 'week', n='1')

        tab(a, 'food'); a.fill('#foodName', '<img src=x onerror=alert(1)> Oats'); a.fill('#foodNotes', 'with banana'); a.set_input_files('#foodPhoto', label)
        a.wait_for_selector('#foodPreview', state='visible'); a.click('#foodSubmit'); synced(a)
        ok('Oats' in a.inner_text('#foodList') and len(photos) == 1, 'add meal with photo')
        ok(a.locator('#foodList img[src^="x"]').count() == 0, 'text is escaped')
        act(a, 'food-edit'); a.fill('#foodName', 'Porridge'); a.click('#foodSubmit'); synced(a)
        ok(a.locator('#foodList .entry').count() == 1 and 'Porridge' in a.inner_text('#foodList') and len(photos) == 1, 'edit meal keeps photo')
        act(a, 'food-edit'); act(a, 'photo-remove'); act(a, 'food-cancel'); ok(a.inner_text('#foodSubmit') == 'Add to journal', 'cancel edit')
        a.fill('#foodSearch', 'banana'); ok(a.locator('#foodList .entry').count() == 1, 'search hit'); a.fill('#foodSearch', 'zzz'); ok('No matches' in a.inner_text('#foodList'), 'search miss'); a.fill('#foodSearch', '')
        a.select_option('#foodFilter', 'Dinner'); ok('No matches' in a.inner_text('#foodList'), 'meal filter'); a.select_option('#foodFilter', '')

        tab(a, 'move'); a.fill('#actName', 'Walk'); a.fill('#actDuration', '25'); a.click('#actSubmit')
        act(a, 'act-edit'); a.fill('#actDuration', '35'); a.click('#actSubmit'); ok('35 min' in a.inner_text('#actList'), 'add/edit activity')
        act(a, 'act-edit'); act(a, 'act-cancel'); a.fill('#actSearch', 'zzz'); ok('No matches' in a.inner_text('#actList'), 'activity search'); a.fill('#actSearch', '')
        ocr_text['v'] = watch; a.set_input_files('#watchPhoto', watch); act(a, 'read-watch')
        a.wait_for_function("document.querySelector('#watchStatus').textContent.includes('Filled')")
        ok(a.input_value('#actName') == 'Outdoor Walk' and a.input_value('#actDuration') == '32' and 'cal' not in a.input_value('#actNotes').lower(), 'watch screenshot (real OCR engine)')
        a.click('#actSubmit'); ok(a.locator('#actList .entry').count() == 2, 'save watch workout')

        tab(a, 'goals'); a.fill('#goalName', 'Read'); a.click('#goalSubmit')
        a.locator('#goalList button:has-text("Mark done today")').click(); ok('1 of 3' in a.inner_text('#goalList'), 'mark habit')
        a.locator('#goalList button:has-text("Undo")').click(); ok('0 of 3' in a.inner_text('#goalList'), 'undo habit')
        a.locator('#goalList button:has-text("Mark done today")').click()
        act(a, 'goal-edit', list='goals'); a.select_option('#goalDays', '1'); a.click('#goalSubmit'); ok('1-week streak' in a.inner_text('#goalList'), 'edit habit and streak')
        act(a, 'goal-edit', list='goals'); act(a, 'goal-cancel')
        a.fill('#wgName', 'walk'); a.select_option('#wgKind', 'minutes'); a.fill('#wgMinutes', '60'); a.click('#wgSubmit')
        ok('67 of 60 minutes' in a.inner_text('#wgList'), 'minutes goal counts activities')
        act(a, 'goal-edit', list='workoutGoals'); act(a, 'wg-cancel')
        act(a, 'goal-edit', list='workoutGoals'); a.select_option('#wgKind', 'days'); a.click('#wgSubmit'); ok('1 of 3 days' in a.inner_text('#wgList'), 'edit workout goal')
        tab(a, 'home'); a.locator('#todayGoals button').first.click()

        tab(a, 'scan'); act(a, 'scan-start'); a.wait_for_selector('[data-action="scan-save"]'); ok('6.3 g' in a.inner_text('#productResult') and '539' not in a.inner_text('#productResult'), 'camera scan flow (fake camera reader)')
        act(a, 'scan-stop'); a.set_input_files('#barcodePhoto', label); a.wait_for_selector('[data-action="scan-save"]'); ok(True, 'barcode photo flow')
        a.fill('#barcode', '3017620422003'); a.click('#barcodeForm button'); a.wait_for_selector('[data-action="scan-save"]')
        act(a, 'scan-save'); act(a, 'scan-save'); ok(a.locator('#productList .entry').count() == 1, 'save product once')
        act(a, 'scan-journal'); a.click('#foodSubmit'); ok('Protein 6.3 g' in a.inner_text('#foodList'), 'scan to journal')
        tab(a, 'scan'); ocr_text['v'] = label; a.set_input_files('#labelPhoto', label); act(a, 'read-label')
        a.wait_for_function("document.querySelector('#ocrStatus').textContent.startsWith('Done')")
        ok([a.input_value(i) for i in ['#labProtein', '#labCarbs', '#labFat', '#labFiber']] == ['9', '37', '8', '4'], 'label read (real OCR engine)')
        a.click('summary:has-text("Recognized")'); ok('Calories' not in a.input_value('#labelText'), 'calories hidden'); act(a, 'copy-label')
        a.fill('#labName', 'Oat cup'); a.click('#labelForm button[type=submit]'); ok(a.locator('#productList .entry').count() == 2, 'save label product')
        act(a, 'label-journal'); ok(a.input_value('#foodName') == 'Oat cup', 'label to journal'); act(a, 'food-cancel')
        tab(a, 'scan'); act(a, 'product-use'); act(a, 'food-cancel'); tab(a, 'scan'); act(a, 'product-delete'); ok(a.locator('#productList .entry').count() == 1, 'delete product')

        tab(a, 'settings'); pid = a.input_value('#profileId'); ok(len(pid) == 6 and pid.isdigit(), 'six-digit id')
        a.fill('#profileName', 'Sammy'); a.click('#profileForm button')
        a.check('[data-reminder="stretch"]'); tab(a, 'home'); ok('stretch' in a.inner_text('#reminders'), 'reminder shows'); synced(a)

        # second device
        _, c = device(b, 820, 1180)
        c.fill('#authEmail', 'me@example.com'); c.fill('#authPassword', 'wrongpass'); c.click('#authSubmit'); c.wait_for_function("document.querySelector('#authMessage').textContent.includes('Invalid')"); ok(True, 'wrong password')
        c.fill('#authPassword', 'password123'); c.click('#authSubmit'); c.wait_for_selector('#app', state='visible'); synced(c)
        ok('Sammy' in c.inner_text('#greeting'), 'login on second device')
        tab(c, 'goals'); ok('Read' in c.inner_text('#goalList') and 'walk' in c.inner_text('#wgList'), 'goals incl. workout goals sync')
        tab(c, 'food'); ok(c.locator('#foodList .entry').count() == 2, 'food syncs'); c.wait_for_selector('#foodList img[src^="blob:"]'); ok(True, 'photo loads on second device')
        tab(c, 'settings'); ok(c.input_value('#profileId') == pid, 'same id on both')
        tab(c, 'food'); c.locator('#foodList .entry:has-text("Porridge") [data-action="food-delete"]').click(); synced(c)
        tab(a, 'food'); a.evaluate("window.dispatchEvent(new Event('online'))"); synced(a)
        ok('Porridge' not in a.inner_text('#foodList') and not photos, 'delete syncs, photo removed')
        # offline edits on one device while the other edits too
        a.context.set_offline(True); a.fill('#foodName', 'Offline soup'); a.click('#foodSubmit'); ok('Offline' in a.inner_text('#syncPill'), 'offline status')
        tab(c, 'food'); c.fill('#foodName', 'Online salad'); c.click('#foodSubmit'); synced(c)
        a.context.set_offline(False); synced(a); c.click('#syncPill'); synced(c)
        ok(all(x in p.inner_text('#foodList') for p in (a, c) for x in ['Offline soup', 'Online salad']), 'offline merge both ways')

        tab(a, 'settings')
        with a.expect_download() as d: act(a, 'export')
        backup = os.path.join(OUT, 'b.json'); d.value.save_as(backup); ok(json.load(open(backup))['food'], 'export')
        a.fill('#newPassword', 'newpassword1'); a.click('#passwordForm button'); a.fill('#newEmail', 'new@example.com'); a.click('#emailForm button')
        tab(a, 'move'); n = a.locator('#actList .entry').count(); act(a, 'act-delete'); ok(a.locator('#actList .entry').count() == n - 1, 'delete activity')
        tab(a, 'goals'); act(a, 'goal-delete', list='goals'); act(a, 'goal-delete', list='workoutGoals'); ok('No habits' in a.inner_text('#goalList'), 'delete goals')
        tab(a, 'settings'); a.set_input_files('#importFile', backup); act(a, 'import'); tab(a, 'goals'); ok('Read' in a.inner_text('#goalList'), 'import restores')
        tab(a, 'settings'); act(a, 'delete-data'); synced(a); c.click('#syncPill'); synced(c)
        tab(c, 'food'); ok('empty' in c.inner_text('#foodList'), 'delete all data reaches other device')
        tab(a, 'settings'); act(a, 'sign-out'); a.wait_for_selector('#auth', state='visible'); ok(not a.is_visible('#app'), 'sign out')
        ok(c.is_visible('#app'), 'other device stays signed in')
        act(a, 'auth-mode', mode='forgot'); a.fill('#authEmail', 'me@example.com'); a.click('#authSubmit'); a.wait_for_function("document.querySelector('#authMessage').textContent.includes('reset link')"); ok(True, 'forgot password'); act(a, 'auth-mode', mode='in')
        a.fill('#authPassword', 'password123'); a.click('#authSubmit'); a.wait_for_selector('#app', state='visible'); synced(a)
        tab(a, 'settings'); act(a, 'sign-out-clear'); a.wait_for_selector('#auth', state='visible'); ok(a.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('run')).length") == 0, 'sign out and clear')

        # another account sees nothing; old-format local data migrates
        _, x = device(b, 1440, 900)
        x.evaluate("""localStorage.setItem('run_wellness_v1', JSON.stringify({food:[{name:'Legacy toast',type:'Breakfast',date:'2026-12-01'}],activities:[],water:{},goals:[{name:'Old habit',days:2,completed:[]}]}))""")
        x.reload(); act(x, 'auth-mode', mode='up'); x.fill('#authEmail', 'other@example.com'); x.fill('#authPassword', 'password123'); x.click('#authSubmit'); x.wait_for_selector('#app', state='visible'); synced(x)
        tab(x, 'food'); ok('Legacy toast' in x.inner_text('#foodList') and 'salad' not in x.inner_text('#foodList'), 'old data migrates, accounts separate')
        x.reload(); x.wait_for_selector('#app', state='visible'); ok('Legacy toast' in x.inner_text('#foodList'), 'stays signed in after reload')

        # layouts
        x.fill('#foodName', 'A very long meal name with many words so wrapping can be checked properly'); x.click('#foodSubmit')
        for w, h, label_ in [(320, 640, 'small'), (390, 844, 'phone'), (820, 1180, 'ipad'), (1440, 900, 'desktop')]:
            x.set_viewport_size({'width': w, 'height': h})
            for t in ['home', 'food', 'move', 'goals', 'scan', 'settings']:
                tab(x, t); over = x.evaluate('document.documentElement.scrollWidth - innerWidth')
                ok(over <= 0, f'no sideways scroll {label_} {t} ({over})')
                if label_ != 'small' and t in ('home', 'food'): x.wait_for_timeout(100); x.screenshot(path=f'{OUT}/{label_}-{t}.png')
        errs = [e for p in (a, c, x) for e in p.errors if 'status of' not in e and 'ERR_INTERNET' not in e]
        print('console errors/warnings:', errs or 'none')

        # offline reload through the service worker
        ctx = b.new_context(); ctx.route('**/@supabase/**', lambda r: r.abort()); p = ctx.new_page(); p.goto(BASE)
        p.wait_for_function('navigator.serviceWorker.controller'); ctx.set_offline(True); p.reload()
        ok(p.is_visible('#auth'), 'app shell opens offline')
    print(len(passed), 'checks passed; screenshots in', OUT)
finally:
    server.kill()
