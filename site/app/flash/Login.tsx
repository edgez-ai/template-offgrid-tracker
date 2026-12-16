"use client";
import {ID} from 'appwrite';
import {useState} from 'react';
import {flashAccount} from '../../lib/flash/client';

export default function Login(){
  const [user,setUser]=useState('');
  const [phrase,setPhrase]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  return <form onSubmit={async e=>{
    e.preventDefault();
    if(busy)return;
    const data=new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      if(!user){
        const token=await flashAccount.createEmailToken({email:String(data.get('email')).trim(),userId:ID.unique(),phrase:true});
        setUser(token.userId);
        setPhrase(token.phrase||'');
      }else{
        await flashAccount.createSession({userId:user,secret:String(data.get('code')).trim()});
        window.location.reload();
      }
    } catch {setError('Sign-in failed. Check your email and try again.');}
    finally{setBusy(false);}
  }}>
    {user?<><p>Check your inbox. {phrase}</p><label>Verification code<input key="code" name="code" autoComplete="one-time-code" required/></label></>:<label>Work email<input key="email" name="email" type="email" autoComplete="email" required/></label>}
    <button disabled={busy}>{user?'Sign in':'Send code'}</button>
    {user&&<button disabled={busy} type="button" onClick={()=>setUser('')}>Change email</button>}
    {error&&<p role="alert">{error}</p>}
  </form>;
}
