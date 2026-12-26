import React from 'react';
import { Link } from 'react-router';
import { useAuth } from '../state/AuthContext';
import { Icon } from '../components/Icon';
import { InfoRow } from '../components/ui';

export default function Help() {
  const { config } = useAuth();
  const gen = config?.generation;
  const editor = config?.editor;
  const billing = config?.billing;
  const audio = config?.audio;
  const limits = config?.limits;

  const providers = gen?.providers || [];
  const configured = providers.filter((p: any) => p.configured).

  return (
    <div className="stack">
      <div className="section-head">
        <div>
          <h2>Central de ajuda</h2>
          <p className="muted small">Como a VisionAI funciona e o que precisa ser configurado no servidor para cada recurso externo funcionar de verdade.</p>
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-title"><Icon name="bolt" size={17} style={{ color: '#b29bff' }} /> Créditos e planos</div>
          <ul className="small muted" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
            <li>Os créditos diários (75 por dia) são renovados uma vez por dia e não se acumulam.</li>
            <li>Os créditos mensais seguem o ciclo do plano contratado e também não se acumulam.</li>
            <li>O consumo usa primeiro os créditos diários e depois os mensais, sempre calculado no servidor.</li>
            <li>Cada bloco iniciado de 5 segundos é cobrado conforme o seu plano: Teste grátis 5, START 6, STANDART 7, PREMIUM 8.</li>
            <li>Se a geração falhar por falha da plataforma ou do provedor, os créditos reservados são estornados automaticamente.</li>
            <li>Contas administrativas especiais têm créditos ilimitados e nenhuma cobrança.</li>
          </ul>
          <div className="row" style={{ gap: 8, marginTop: 10 }}>
            <Link to="/creditos" className="btn btn-sm">Meu extrato</Link>
            <Link to="/planos" className="btn btn-sm">Planos e preços</Link>
          </div>
        </div>

        <div className="card">
          <div className="card-title"><Icon name="shield" size={17} style={{ color: '#b29bff' }} /> Privacidade e segurança</div>
          <ul className="small muted" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
            <li>Projetos, arquivos, personagens e créditos são acessíveis apenas ao dono da conta; o servidor valida cada requisição.</li>
            <li>Chaves de provedores ficam apenas em variáveis de ambiente do servidor e nunca são enviadas ao navegador.</li>
            <li>Arquivos enviados são validados por tipo, tamanho e duração conforme o seu plano.</li>
            <li>Pagamentos só são confirmados por webhook autenticado do gateway; nada é marcado como pago pelo frontend.</li>
            <li>Você pode baixar seus dados ou excluir a conta em Configurações → Privacidade.</li>
          </ul>
        </div>
      </div>

      <div className="card">
        <div className="card-title"><Icon name="help" size={17} style={{ color: '#b29bff' }} /> Recursos externos e o que falta configurar</div>
        <p className="small muted" style={{ marginBottom: 10 }}>
          Esta página mostra o estado real informado pelo servidor. Recursos sem credenciais configuradas ficam claramente indisponíveis — nada é simulado.
        </p>
        <div className="stack" style={{ gap: 8 }}>
          <InfoRow label="Geração de vídeo (real)">
            {gen?.available
              ? <span className="badge ok">Disponível</span>
              : <span className="badge warn">Não configurada</span>}
          </InfoRow>
          {providers.map((p: any) => (
            <InfoRow key={p.id} label={`Provedor: ${p.name}`}>
              <span className="row wrap" style={{ gap: 6, justifyContent: 'flex-end' }}>
                <span className={`badge ${p.status === 'active' && p.configured ? 'ok' : p.status === 'disabled' ? 'danger' : 'warn'}`}>
                  {p.status === 'disabled' ? 'Desativado' : p.configured ? 'Configurado' : 'Sem credencial'}
                </span>
                {!p.configured && p.requiredEnv?.length ? (
                  <span className="tiny muted">Configure no servidor: {p.requiredEnv.join(', ')}</span>
                ) : null}
              </span>
            </InfoRow>
          ))}
          <InfoRow label="Vídeo para vídeo (edição/transformação)">
            {providers.some((p: any) => p.status === 'active' && p.configured)
              ? <span className="small">Disponível apenas para os modelos marcados com suporte a vídeo de entrada.</span>
              : <span className="small muted">Depende de um provedor configurado que suporte vídeo de entrada.</span>}
          </InfoRow>
          <InfoRow label="Editor (ffmpeg no servidor)">
            {editor?.ffmpeg ? <span className="badge ok">Disponível</span> : <span className="badge warn">Indisponível</span>}
          </InfoRow>
          <InfoRow label="Textos sobrepostos no editor">
            {editor?.textOverlay ? <span className="badge ok">Disponível</span> : <span className="badge warn">Sem fonte TTF no servidor</span>}
          </InfoRow>
          <InfoRow label="Narração (voz sintética)">
            {audio?.ttsAvailable ? <span className="badge ok">Disponível ({audio.provider})</span> : <span className="badge warn">Requer {audio?.requiredEnv?.join(', ') || 'OPENAI_API_KEY'}</span>}
          </InfoRow>
          <InfoRow label="Pagamentos (Pix / assinatura)">
            {billing?.provider && billing?.configured
              ? <span className="badge ok">Gateway configurado</span>
              : <span className="badge warn">Gateway não configurado{billing?.requiredEnv?.length ? ` — configure ${billing.requiredEnv.join(', ')}` : ''}</span>}
          </InfoRow>
        </div>
      </div>

      <div className="card">
        <div className="card-title"><Icon name="text" size={17} style={{ color: '#b29bff' }} /> Perguntas frequentes</div>
        <div className="stack" style={{ gap: 14 }}>
          <div>
            <strong style={{ fontSize: 14 }}>Como faço um vídeo a partir de texto?</strong>
            <p className="small muted" style={{ marginTop: 4 }}>Abra Criar vídeo (modo Texto para vídeo), descreva a cena, escolha estilo, proporção, duração, resolução, câmera, iluminação e modelo. O custo em créditos aparece antes de confirmar. Acompanhe o processamento em Meus projetos.</p>
          </div>
          <div>
            <strong style={{ fontSize: 14 }}>Por que meu vídeo falhou e meus créditos voltaram?</strong>
            <p className="small muted" style={{ marginTop: 4 }}>Quando o provedor recusa a tarefa, excede o tempo limite ou falha, os créditos reservados são estornados automaticamente e o motivo real aparece no projeto. Nada é apresentado como concluído sem a confirmação do provedor.</p>
          </div>
          <div>
            <strong style={{ fontSize: 14 }}>Posso usar os vídeos gerados no editor?</strong>
            <p className="small muted" style={{ marginTop: 4 }}>Sim. No Editor, adicione vídeos da sua biblioteca de uploads (incluindo vídeos gerados) à linha do tempo, corte início e fim, reordene cenas, insira textos, escolha transição fade, adicione uma trilha de áudio e exporte em MP4.</p>
          </div>
          <div>
            <strong style={{ fontSize: 14 }}>Quais formatos de arquivo são aceitos?</strong>
            <p className="small muted" style={{ marginTop: 4 }}>
              Imagens: {(limits?.uploadExtensions?.image || ['png', 'jpg', 'jpeg', 'webp']).join(', ')}. Vídeos: {(limits?.uploadExtensions?.video || ['mp4', 'webm', 'mov']).join(', ')}. Áudio: {(limits?.uploadExtensions?.audio || ['mp3', 'wav', 'ogg']).join(', ')}. Tamanho máximo por arquivo: {limits?.maxUploadBytes ? `${Math.round(limits.maxUploadBytes / 1024 / 1024)} MB` : 'conforme o plano'} e a duração é validada conforme o seu plano.
            </p>
          </div>
          <div>
            <strong style={{ fontSize: 14 }}>Como funcionam os limites de duração e resolução?</strong>
            <p className="small muted" style={{ marginTop: 4 }}>Teste grátis vai até 720p e 30s por vídeo; START até 1080p e 1min; STANDART até 2K e 1min30s; PREMIUM até 4K e 3min. Contas administrativas especiais podem chegar a 20min e 4K, sempre respeitando a capacidade real do modelo escolhido.</p>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title"><Icon name="card" size={17} style={{ color: '#b29bff' }} /> Planos e cobrança</div>
        <p className="small muted">
          Teste grátis: R$ 0,00 por 10 dias. START: R$ 19,90/mês. STANDART: R$ 34,90/mês. PREMIUM: R$ 69,90/mês.
          Assinaturas com Pix ou cartão são confirmadas pelo webhook do gateway; cancele quando quiser na página de planos.
        </p>
        <Link to="/planos" className="btn btn-sm" style={{ marginTop: 8 }}>Ver planos</Link>
      </div>
    </div>
  );
}
