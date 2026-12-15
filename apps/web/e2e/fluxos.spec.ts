// Fluxos de ponta a ponta no navegador real, em tela de celular (Pixel 7) e de computador.
// Banco de teste recriado pelo e2e-server; WhatsApp simulado (o código aparece na tela, nada é enviado).
import { expect, test, type Page } from '@playwright/test';
import * as OTPAuth from 'otpauth';

// Cada projeto agenda numa empresa e entra no painel da outra (o dono cadastra o autenticador uma única vez).
const PLAN = {
  celular: { book: 'studio-aurora', service: /Corte feminino/, panel: 'barbearia-norte', owner: '21990000002', other: 'barbearia-norte' },
  desktop: { book: 'barbearia-norte', service: /^Barba/, panel: 'studio-aurora', owner: '11990000001', other: 'studio-aurora' },
} as const;
const plan = (name: string) => PLAN[name as keyof typeof PLAN];

const randomPhone = () => `11 9${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'a página não pode rolar para o lado').toBeLessThanOrEqual(1);
}

async function loginWithCode(page: Page, phone: string) {
  await page.getByLabel('Seu celular com DDD').fill(phone);
  await page.getByRole('button', { name: 'Receber código no WhatsApp' }).click();
  await expect(page.getByTestId('dev-code')).toHaveText(/^\d{6}$/);
  await expect(page.getByText('Modo de teste: nenhuma mensagem foi enviada.')).toBeVisible();
  await page.getByLabel('Código', { exact: true }).fill((await page.getByTestId('dev-code').textContent())!);
}

// Qualquer erro de JavaScript na página reprova o teste: tela quebrada nunca passa despercebida.
const pageErrors: string[] = [];
test.beforeEach(({ page }) => { pageErrors.length = 0; page.on('pageerror', (e) => pageErrors.push(e.message)); });
test.afterEach(() => { expect(pageErrors, 'erros de JavaScript na página').toEqual([]); });

test('cliente agenda, remarca e cancela sem senha', async ({ page }, info) => {
  const p = plan(info.project.name);
  // Primeira tela: apresentação da empresa (quem somos, serviços, onde fica).
  await page.goto(`/${p.book}`);
  for (const h of ['Quem somos', 'Serviços', 'Quem vai te atender', 'Onde estamos']) await expect(page.getByRole('heading', { name: h })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Abrir no mapa' })).toHaveAttribute('href', /^https:\/\/www\.google\.com\/maps\/search\//);
  await noHorizontalScroll(page);

  // Tocar num serviço já abre o agendamento com ele escolhido (vai direto para "Com quem?").
  await page.getByRole('link', { name: p.service }).click();
  await expect(page).toHaveURL(new RegExp(`/${p.book}/agendar\\?servico=`));
  await expect(page.getByRole('heading', { name: 'Com quem?' })).toBeVisible();
  await page.getByRole('button', { name: /Tanto faz/ }).click();

  // Escolhe um dia que não seja hoje: um horário de hoje pode cair dentro da antecedência de cancelamento,
  // e aí (corretamente) a pessoa não pode mais remarcar pelo app — o teste dependeria da hora em que roda.
  const days = page.getByRole('radiogroup', { name: 'Dia' }).getByRole('radio');
  await expect(days.first()).toBeVisible();
  await days.nth(1).click();
  const times = page.getByRole('radiogroup', { name: 'Horário' }).getByRole('radio');
  await expect(times.first()).toBeVisible();
  await times.first().click();
  await expect(times.first()).toHaveAttribute('aria-checked', 'true');
  await noHorizontalScroll(page);
  await page.getByRole('button', { name: 'Continuar' }).click();

  await loginWithCode(page, randomPhone());

  await expect(page.getByRole('heading', { name: 'Como podemos te chamar?' })).toBeVisible();
  await page.getByLabel('Seu nome').fill('Cliente de Teste');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByText('Para agendar, precisamos da sua concordância.')).toBeVisible();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continuar' }).click();

  await expect(page.getByRole('heading', { name: 'Confira e confirme' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar agendamento' }).click();
  await expect(page.getByRole('heading', { name: 'Agendado!' })).toBeVisible();
  await expect(page.getByTestId('ticket')).toBeVisible();
  await noHorizontalScroll(page);

  await page.getByRole('link', { name: 'Ver meus horários' }).click();
  await expect(page.getByTestId('upcoming')).toHaveCount(1);
  const before = await page.getByTestId('upcoming').innerText();

  // Remarcar
  await page.getByRole('button', { name: 'Remarcar' }).click();
  await page.getByRole('radiogroup', { name: 'Dia' }).getByRole('radio').nth(2).click(); // outro dia futuro (ver acima)
  const newTimes = page.getByRole('radiogroup', { name: 'Horário' }).getByRole('radio');
  await expect(newTimes.first()).toBeVisible();
  await newTimes.first().click();
  await page.getByRole('button', { name: 'Confirmar troca' }).click();
  await expect(page.getByText('Horário alterado.')).toBeVisible();
  await expect(page.getByTestId('upcoming')).toHaveCount(1);
  expect(await page.getByTestId('upcoming').innerText()).not.toBe(before);

  // Cancelar (com confirmação)
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await page.getByRole('button', { name: 'Cancelar horário' }).click();
  await expect(page.getByText('Agendamento cancelado.')).toBeVisible();
  await expect(page.getByText('Você não tem horários marcados.')).toBeVisible();

  // Isolamento: a sessão desta empresa não abre "Meus horários" da outra.
  await page.goto(`/${p.other}/meus-horarios`);
  await expect(page.getByLabel('Seu celular com DDD')).toBeVisible();
});

test('dono entra no painel com código + autenticador e personaliza', async ({ page }, info) => {
  const p = plan(info.project.name);
  await page.goto(`/${p.panel}/painel`);
  await loginWithCode(page, p.owner);

  // Primeiro acesso: cadastrar o aplicativo autenticador.
  await expect(page.getByRole('heading', { name: 'Ative o aplicativo autenticador' })).toBeVisible();
  const secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30, algorithm: 'SHA1' });
  await page.getByLabel('Código do aplicativo').fill(totp.generate());
  await expect(page.getByTestId('recovery-codes').getByRole('listitem')).toHaveCount(8);
  await page.getByRole('button', { name: 'Já guardei, abrir o painel' }).click();

  for (const tab of ['Agenda', 'Serviços', 'Profissionais', 'Folgas', 'Aparência', 'Equipe', 'Segurança']) {
    await expect(page.getByRole('tab', { name: tab })).toBeVisible();
  }

  // Marcar horário pelo painel (cliente no balcão ou por telefone).
  await page.getByRole('button', { name: 'Marcar horário' }).click();
  await expect(page.getByRole('heading', { name: 'Marcar horário para um cliente' })).toBeVisible();
  await page.getByRole('radiogroup', { name: 'Horário' }).getByRole('radio').first().click();
  await page.getByLabel('Nome do cliente').fill('Cliente do Balcão');
  await page.getByLabel('Celular do cliente').fill(randomPhone());
  await page.getByRole('button', { name: /^Marcar .*\d{2}:\d{2}$/ }).click();
  await expect(page.getByText(/^Marcado: Cliente do Balcão/)).toBeVisible();
  await expect(page.getByText('marcado pelo painel').first()).toBeVisible();

  // Personalização: novo serviço aparece para o cliente.
  await page.getByRole('tab', { name: 'Serviços' }).click();
  await page.getByRole('button', { name: 'Novo serviço' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Hidratação express');
  await page.getByLabel('Duração (min)').fill('20');
  await page.getByLabel('Preço (R$)').fill('35,00');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Hidratação express')).toBeVisible();
  await expect(page.getByText('Ninguém faz este serviço ainda', { exact: false })).toBeVisible();

  // Sem profissional o serviço não aparece ao cliente; o dono escolhe quem faz.
  await page.getByRole('tab', { name: 'Profissionais' }).click();
  await page.getByRole('button', { name: 'Editar' }).first().click();
  await page.getByRole('button', { name: 'Hidratação express' }).click();
  await expect(page.getByRole('button', { name: 'Hidratação express' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('button', { name: 'Novo profissional' })).toBeVisible();

  await page.getByRole('tab', { name: 'Aparência' }).click();
  await page.getByLabel('Frase de apresentação').fill('Agora com hora marcada pelo celular');
  await page.getByLabel('Quem somos').fill('Texto novo de apresentação.\n\nSegundo parágrafo.');
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByText('Salvo. Os clientes já veem o novo visual.')).toBeVisible();

  await page.getByRole('tab', { name: 'Segurança' }).click();
  await expect(page.getByText('O registro está íntegro')).toBeVisible();

  await page.goto(`/${p.panel}`);
  await expect(page.getByText('Agora com hora marcada pelo celular')).toBeVisible();
  await expect(page.getByText('Segundo parágrafo.')).toBeVisible();
  await expect(page.getByRole('link', { name: /Hidratação express/ })).toBeVisible();
});

test('apresentação animada e bolha em todo toque (e nada se mexe com "menos movimento")', async ({ page }, info) => {
  const p = plan(info.project.name);
  await page.goto(`/${p.book}`);
  await expect(page.getByRole('heading', { name: 'Serviços' })).toBeVisible();
  await page.waitForTimeout(900); // abertura termina
  await page.screenshot({ path: info.outputPath('apresentacao.png') });

  // O resto da página aparece conforme a pessoa rola: ao chegar no fim, "Onde estamos" está inteiro na tela.
  const onde = page.locator('section', { has: page.getByRole('heading', { name: 'Onde estamos' }) });
  await page.mouse.wheel(0, 4000);
  await page.waitForTimeout(400);
  await expect.poll(() => onde.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
  await page.screenshot({ path: info.outputPath('apresentacao-fim.png') });
  await page.evaluate(() => window.scrollTo(0, 0));

  // Toque no botão principal: a bolha nasce dentro dele.
  const cta = page.getByRole('link', { name: 'Agendar horário' });
  const box = (await cta.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await expect(cta.locator('.ripple')).toHaveCount(1);
  await page.waitForTimeout(90);
  await page.screenshot({ path: info.outputPath('bolha.png'), clip: { x: Math.max(0, box.x - 20), y: Math.max(0, box.y - 20), width: box.width + 40, height: box.height + 40 } });
  await page.mouse.up();
  await expect(cta.locator('.ripple')).toHaveCount(0, { timeout: 2000 });

  // Quem pediu "menos movimento" no aparelho: sem bolha e sem animação de entrada.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/${p.book}/agendar`);
  const first = page.getByRole('heading', { name: 'O que você quer agendar?' });
  await expect(first).toBeVisible();
  const btn = page.getByRole('button', { name: p.service });
  const b2 = (await btn.boundingBox())!;
  await page.mouse.move(b2.x + 10, b2.y + 10);
  await page.mouse.down();
  await expect(btn.locator('.ripple')).toHaveCount(0);
  await page.mouse.up();
  const dur = await page.locator('section').first().evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
  expect(dur).toBeLessThan(0.01);
});
